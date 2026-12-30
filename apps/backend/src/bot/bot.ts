import { effectiveLanguage, notificationText, pickLocalized } from "@/lib/i18n";
import { decideChannelMove } from "@/lib/sponsorClaim";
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
import { dispatchOutboxSoon, enqueueNotification } from "@/lib/outbox";
import { classifyTelegramError, telegramFetch, telegramPacer } from "@/lib/telegramDelivery";
import { recordChannelPostOptOutsForSponsor } from "../queues/channelPosts";

const BOT_TEXT = {
  en: {
    campaign: "Open the raffle campaign below to buy tickets.",
    campaignButton: "Open campaign",
    welcome: "Welcome to Spinlet! Tap below to browse items and enter to win.",
    openButton: "Open Spinlet",
    invalidTopup: "This top-up request is no longer valid.",
    wrongAccount: "This top-up request does not match your account.",
    expired: "This invoice has expired. Please create a new top-up.",
  },
  fa: {
    campaign: "برای خرید بلیت، کمپین قرعه‌کشی را از دکمه زیر باز کنید.",
    campaignButton: "باز کردن کمپین",
    welcome: "به Spinlet خوش آمدید! برای دیدن جایزه‌ها و شرکت در قرعه‌کشی، دکمه زیر را بزنید.",
    openButton: "باز کردن Spinlet",
    invalidTopup: "این درخواست افزایش موجودی دیگر معتبر نیست.",
    wrongAccount: "این درخواست افزایش موجودی متعلق به حساب شما نیست.",
    expired: "این صورت‌حساب منقضی شده است. لطفاً دوباره درخواست دهید.",
  },
} as const;

async function botText(sql: ReturnType<typeof createDbClient>, telegramId: number) {
  const [user] = await sql<{ language: string | null }[]>`
    select language from users where telegram_id = ${telegramId}
  `;
  return BOT_TEXT[effectiveLanguage(user?.language)];
}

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
    const text = await botText(sql, from.id);
    if (payload.startsWith("campaign_")) {
      // Raffle Hub share link: open the Mini App on the campaign item.
      const itemId = payload.slice("campaign_".length);
      await ctx.reply(text.campaign, {
        reply_markup: {
          inline_keyboard: [
            [
              {
                text: text.campaignButton,
                web_app: { url: `${env.MINIAPP_ORIGIN}?startapp=campaign_${itemId}` },
              },
            ],
          ],
        },
      });
      return;
    }
    if (payload) await attributeReferral(sql, from.id, payload);

    await ctx.reply(text.welcome, {
      reply_markup: {
        inline_keyboard: [[{ text: text.openButton, web_app: { url: env.MINIAPP_ORIGIN } }]],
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
    const text = await botText(sql, query.from.id);
    if (!request) {
      await ctx.answerPreCheckoutQuery(false, text.invalidTopup);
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
      await ctx.answerPreCheckoutQuery(false, text.wrongAccount);
      return;
    }
    if (request.expires_at && new Date(request.expires_at).getTime() <= Date.now()) {
      await ctx.answerPreCheckoutQuery(false, text.expired);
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
    // "expired" still proceeds: Telegram has already taken the Stars.
    if (!request || (request.status !== "pending" && request.status !== "expired")) return;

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
        status: "pending",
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
      amountUsd = payment.total_amount * Number(rateRow?.stars_to_usd_rate ?? 0.013);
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
      // Duplicate charge id: already credited. Anything else must fail the
      // webhook so Telegram redelivers the paid update.
      if ((err as { code?: string })?.code === "23505") return;
      throw err;
    }
    dispatchOutboxSoon(sql, env);
  });

  // Approve / Decline on a request to move this account's channel.
  bot.callbackQuery(/^claim:([ad]):([0-9a-f-]{36})$/, async (ctx) => {
    const [, action, requestId] = ctx.match as RegExpMatchArray;
    const sql = createDbClient(env);
    const result = await decideChannelMove(sql, env, {
      requestId: requestId as string,
      userId: ctx.from.id,
      approve: action === "a",
    });
    const [user] = await sql<{ language: string | null }[]>`
      select language from users where telegram_id = ${ctx.from.id}
    `;
    const reply = pickLocalized(
      notificationText("sponsor_claim_result", { result }),
      effectiveLanguage(user?.language),
    );
    await ctx.answerCallbackQuery({ text: reply.body, show_alert: true });
    // A blocked approval keeps its buttons so it can be retried.
    if (result !== "blocked") await ctx.editMessageReplyMarkup();
    dispatchOutboxSoon(sql, env);
  });

  // Raffle Hub P4 verification-code proof: a sponsor posts their one-time
  // code in their channel. Posting requires channel admin, so a matching
  // channel_post (right channel username, unexpired code) proves admin.
  // Manual platform review still decides approval (v1, no auto-approve);
  // this only stamps verify_method='code' + bot_verified_at for the queue.
  bot.on("channel_post", async (ctx) => {
    const post = ctx.channelPost;
    const text = post.text ?? post.caption ?? "";
    const username = post.chat.username;
    if (!text || !username) return;
    const codeMatch = text.match(/RAFFLE-[A-Z0-9]{6}/);
    if (!codeMatch) return;
    const sql = createDbClient(env);
    const matched = await sql.begin(async (tx) => {
      const [sponsor] = await tx<{ id: string; user_id: string; status: string }[]>`
        select id, user_id, status from sponsors
        where lower(channel_username) = lower(${username})
          and verification_code = ${codeMatch[0]}
          and verification_code_expires_at > now()
          and status in ('pending', 'verified')
        for update
      `;
      if (!sponsor) return null;
      await tx`
        update sponsors
        set verify_method = 'code', bot_verified_at = now(),
            channel_id = ${post.chat.id},
            channel_title = coalesce(${post.chat.title ?? null}, channel_title),
            reverify_required = false, verification_code = null,
            verification_code_expires_at = null, updated_at = now()
        where id = ${sponsor.id}
      `;
      await enqueueNotification(tx, {
        userId: sponsor.user_id,
        type: "sponsor_channel_verified",
        text: notificationText("sponsor_channel_verified", {
          reverify: sponsor.status === "verified",
        }),
        metadata: { sponsorId: sponsor.id },
      });
      return sponsor;
    });
    if (matched) dispatchOutboxSoon(sql, env);
  });

  // Bot removed from a sponsor channel (scenario 16): live campaigns
  // continue untouched (escrow locked, last verified identity shown);
  // the sponsor must re-verify before creating another campaign.
  bot.on("my_chat_member", async (ctx) => {
    const update = ctx.myChatMember;
    if (update.chat.type !== "channel") return;
    const newStatus = update.new_chat_member.status;
    if (newStatus !== "left" && newStatus !== "kicked") return;
    const sql = createDbClient(env);
    const flagged = await sql.begin(async (tx) => {
      const [sponsor] = await tx<{ id: string; user_id: string }[]>`
        select id, user_id from sponsors
        where (channel_id = ${update.chat.id}
               or (${update.chat.username ?? null}::text is not null
                   and lower(channel_username) = lower(${update.chat.username ?? ""})))
          and status = 'verified' and reverify_required = false
        for update
      `;
      if (!sponsor) return null;
      await tx`
        update sponsors set reverify_required = true, updated_at = now()
        where id = ${sponsor.id}
      `;
      // E7: bot removed stops channel posts (reverify_required already
      // blocks the guard; opt-out records make the stop explicit/durable
      // so re-verifying alone does not silently re-enable posting).
      const channelPostsStopped = await recordChannelPostOptOutsForSponsor(tx, {
        sponsorId: sponsor.id,
        sponsorUserId: sponsor.user_id,
        reason: "bot_removed",
      });
      await enqueueNotification(tx, {
        userId: sponsor.user_id,
        type: "sponsor_reverify_required",
        text: notificationText("sponsor_reverify_required", {}),
        metadata: { sponsorId: sponsor.id, channelPostsStopped },
      });
      return sponsor;
    });
    if (flagged) dispatchOutboxSoon(sql, env);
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
