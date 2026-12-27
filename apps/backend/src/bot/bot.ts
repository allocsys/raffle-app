import { Bot, webhookCallback } from "grammy";
import { logger, reportError } from "@/lib/logger";
import type { Env } from "@/lib/env";
import { createDbClient } from "@/lib/db/client";
import type { WalletTopupRequestRow } from "@/lib/db/types";
import { topupColumns } from "@/lib/db/columns";
import { applyTopupConfirmation } from "@/lib/payments/confirmation";
import { validateStarsBinding } from "@/lib/payments/validation";
import { upsertTelegramUser } from "@/lib/users/upsert";
import { attributeReferral } from "@/lib/users/attribution";
import { dispatchOutboxSoon } from "@/lib/outbox";
import { classifyTelegramError, telegramFetch, telegramPacer } from "@/lib/telegramDelivery";

// Thin bot: /start (+ referral attribution), Stars pre-checkout + successful_payment.
// Webhook authenticity: Telegram secret_token header, validated by grammy
// (createBotWebhookHandler fails closed when TELEGRAM_WEBHOOK_SECRET is unset).
export function createBot(env: Env) {
  const bot = new Bot(env.BOT_TOKEN, {
    client: {
      // Every Bot API call gets AbortSignal.timeout(10s); webhook-reply is
      // disabled so sends really go through fetch (timeout + error
      // classification below) instead of being swallowed into the webhook
      // response where a 429/403 would be invisible.
      fetch: telegramFetch,
      timeoutSeconds: 10,
      canUseWebhookReply: () => false,
    },
  });
  // Pacing + classification for bot sends: sendMessage goes through the
  // shared ~25/s global + 1/s per-chat pacer (pre-checkout answers are
  // deadline-bound and skip pacing). Terminal/rate-limit failures are logged
  // classified, not retried inline — webhook redelivery would duplicate.
  bot.api.config.use(async (prev, method, payload, signal) => {
    if (method === "sendMessage") {
      const chatId = (payload as { chat_id?: string | number }).chat_id;
      if (chatId !== undefined) await telegramPacer.acquire(chatId);
    }
    try {
      return await prev(method, payload, signal);
    } catch (err) {
      const classified = classifyTelegramError(err);
      logger.error("telegram_bot_api_failed", {
        method,
        kind: classified.kind,
        status: classified.status,
        retryAfterSeconds: classified.retryAfterSeconds,
        message: classified.message,
      });
      throw err;
    }
  });

  bot.command("start", async (ctx) => {
    const from = ctx.from;
    if (!from) return;
    const sql = createDbClient(env);
    await upsertTelegramUser(
      sql,
      {
        id: from.id,
        first_name: from.first_name,
        last_name: from.last_name,
        username: from.username,
        language_code: from.language_code,
      },
      { force: true },
    );
    // Referral deep link `/start ref_<code>` (legacy ref_<telegramId> also accepted).
    // attributeReferral validates the referrer exists and the user is genuinely new;
    // a bad code no longer breaks /start with an FK violation.
    const payload = ctx.match?.toString() ?? "";
    if (payload) await attributeReferral(sql, from.id, payload);

    await ctx.reply("Welcome to Raffle! Tap below to browse items and enter to win.", {
      reply_markup: {
        inline_keyboard: [[{ text: "Open Raffle", web_app: { url: env.MINIAPP_ORIGIN } }]],
      },
    });
  });

  bot.on("pre_checkout_query", async (ctx) => {
    const query = ctx.preCheckoutQuery;
    const sql = createDbClient(env);
    const [request] = await sql<WalletTopupRequestRow[]>`
      select ${topupColumns(sql)} from wallet_topup_requests
      where provider_ref = ${query.invoice_payload} and method = 'stars'
    `;
    if (!request) {
      await ctx.answerPreCheckoutQuery(false, "This top-up request is no longer valid.");
      return;
    }
    const binding = validateStarsBinding(
      { payerTelegramId: query.from.id, currency: query.currency, totalAmount: query.total_amount },
      {
        userId: request.user_id,
        requestedStars: request.requested_amount ? Number(request.requested_amount) : null,
        status: request.status,
      },
    );
    if (!binding.ok) {
      await ctx.answerPreCheckoutQuery(false, "This top-up request does not match your account.");
      return;
    }
    if (request.expires_at && new Date(request.expires_at).getTime() <= Date.now()) {
      await ctx.answerPreCheckoutQuery(
        false,
        "This invoice has expired. Please create a new top-up.",
      );
      return;
    }
    await ctx.answerPreCheckoutQuery(true);
  });

  bot.on("message:successful_payment", async (ctx) => {
    const payment = ctx.message.successful_payment;
    const sql = createDbClient(env);
    const [request] = await sql<WalletTopupRequestRow[]>`
      select ${topupColumns(sql)} from wallet_topup_requests
      where provider_ref = ${payment.invoice_payload} and method = 'stars'
    `;
    if (!request || request.status !== "pending") return;

    // Bind payer / currency / amount to the request (audit P0-3). A mismatch means the
    // payment does not credit this wallet; it is logged for manual reconciliation
    // (Telegram has already taken the Stars, so ops must refund via Bot API if needed).
    const binding = validateStarsBinding(
      {
        payerTelegramId: ctx.from?.id,
        currency: payment.currency,
        totalAmount: payment.total_amount,
      },
      {
        userId: request.user_id,
        requestedStars: request.requested_amount ? Number(request.requested_amount) : null,
        status: request.status,
      },
    );
    if (!binding.ok) {
      logger.error("stars_payment_binding_mismatch", {
        topupRequestId: request.id,
        reason: binding.error,
      });
      return;
    }

    // Quote-locked USD amount from invoice creation; fall back to live rate only for
    // legacy requests created before quote-locking existed.
    let amountUsd = request.quoted_amount_usd ? Number(request.quoted_amount_usd) : null;
    if (amountUsd === null) {
      const [rateRow] = await sql<{ stars_to_usd_rate: string }[]>`
        select stars_to_usd_rate from platform_settings where id = true
      `;
      amountUsd = payment.total_amount * Number(rateRow?.stars_to_usd_rate ?? 0.015);
    }

    try {
      await applyTopupConfirmation(sql, {
        requestId: request.id,
        amountUsd,
        providerChargeId: payment.telegram_payment_charge_id, // unique in DB
      });
    } catch (err) {
      // Unique charge-id violation = this charge already credited another request.
      reportError(err, { msg: "stars_confirmation_failed", topupRequestId: request.id }, env);
      return;
    }
    dispatchOutboxSoon(sql, env);
  });

  return bot;
}

export function createBotWebhookHandler(env: Env) {
  if (!env.TELEGRAM_WEBHOOK_SECRET) {
    // Fail closed: without secret_token validation anyone could forge updates.
    return async () =>
      new Response(JSON.stringify({ error: "webhook_secret_not_configured" }), {
        status: 503,
        headers: { "Content-Type": "application/json" },
      });
  }
  return webhookCallback(createBot(env), "std/http", {
    secretToken: env.TELEGRAM_WEBHOOK_SECRET,
  });
}
