import { Bot, webhookCallback } from "grammy";
import type { Env } from "@/lib/env";
import { createDbClient } from "@/lib/db/client";
import type { WalletTopupRequestRow } from "@/lib/db/types";
import { applyTopupConfirmation } from "@/lib/payments/confirmation";
import { validateStarsBinding } from "@/lib/payments/validation";
import { upsertTelegramUser } from "@/lib/users/upsert";
import { attributeReferral } from "@/lib/users/attribution";
import { dispatchOutbox } from "@/lib/outbox";

// Thin bot: /start (+ referral attribution), Stars pre-checkout + successful_payment.
// Webhook authenticity: Telegram secret_token header, validated by grammy
// (createBotWebhookHandler fails closed when TELEGRAM_WEBHOOK_SECRET is unset).
export function createBot(env: Env) {
  const bot = new Bot(env.BOT_TOKEN);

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
      select * from wallet_topup_requests
      where provider_ref = ${query.invoice_payload} and method = 'stars'
      -- cache-bust: now()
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
      await ctx.answerPreCheckoutQuery(false, "This invoice has expired. Please create a new top-up.");
      return;
    }
    await ctx.answerPreCheckoutQuery(true);
  });

  bot.on("message:successful_payment", async (ctx) => {
    const payment = ctx.message.successful_payment;
    const sql = createDbClient(env);
    const [request] = await sql<WalletTopupRequestRow[]>`
      select * from wallet_topup_requests
      where provider_ref = ${payment.invoice_payload} and method = 'stars'
      -- cache-bust: now()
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
      console.error("stars payment binding mismatch", {
        requestId: request.id,
        reason: binding.error,
        chargeId: payment.telegram_payment_charge_id,
      });
      return;
    }

    // Quote-locked USD amount from invoice creation; fall back to live rate only for
    // legacy requests created before quote-locking existed.
    let amountUsd = request.quoted_amount_usd ? Number(request.quoted_amount_usd) : null;
    if (amountUsd === null) {
      const [rateRow] = await sql<{ stars_to_usd_rate: string }[]>`
        select stars_to_usd_rate from platform_settings where id = true
        -- cache-bust: now()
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
      console.error("stars confirmation failed", request.id, err);
      return;
    }
    await dispatchOutbox(sql, env).catch((err) => console.error("outbox dispatch", err));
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
  return webhookCallback(createBot(env), "cloudflare-mod", {
    secretToken: env.TELEGRAM_WEBHOOK_SECRET,
  });
}
