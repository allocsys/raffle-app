import { Bot, webhookCallback } from "grammy";
import type { Env } from "@/lib/env";
import { createDbClient } from "@/lib/db/client";
import type { WalletTopupRequestRow } from "@/lib/db/types";
import { applyTopupConfirmation } from "@/lib/payments/confirmation";

// The bot is intentionally thin (plan.md Platform: Telegram — "Telegram Bot is intentionally
// thin — it only handles /start ... and outbound notifications"). Everything else (browsing,
// buying, wallet, watchlist, draw animation) lives in the Mini App, reached via /start's WebApp
// button.
export function createBot(env: Env) {
  const bot = new Bot(env.BOT_TOKEN);

  bot.command("start", async (ctx) => {
    const from = ctx.from;
    if (!from) return;

    const sql = createDbClient(env);

    // Referral deep link: `/start ref_<telegramId>` (plan.md Referral System — "unique referral
    // links per user"; format itself is still an open question, raw ID used as a placeholder,
    // matching src/api/routes/referral.ts's current link shape).
    const payload = ctx.match?.toString() ?? "";
    const referrerMatch = /^ref_(\d+)$/.exec(payload);
    // Telegram user IDs are well within Number.MAX_SAFE_INTEGER today; kept as `number` (not
    // `bigint`) purely so it round-trips cleanly through postgres.js's query parameter typing —
    // the `telegram_id` column itself is still `bigint` in Postgres.
    const referrerId = referrerMatch?.[1] ? Number(referrerMatch[1]) : null;
    const validReferrerId = referrerId && referrerId !== from.id ? referrerId : null;

    await sql`
      insert into users (telegram_id, username, first_name, last_name, language_code, referred_by)
      values (${from.id}, ${from.username ?? null}, ${from.first_name}, ${from.last_name ?? null},
              ${from.language_code ?? null}, ${validReferrerId})
      on conflict (telegram_id) do nothing
    `;

    // Abuse prevention: one referral attribution per new Telegram user ID (plan.md), enforced
    // both by `referrals.referred_id` being a primary key and this insert being a no-op for a
    // user who already exists (the `on conflict do nothing` above already covers the user row;
    // this second insert only fires for a genuinely brand-new user with a valid referrer).
    if (validReferrerId) {
      await sql`
        insert into referrals (referrer_id, referred_id)
        values (${validReferrerId}, ${from.id})
        on conflict (referred_id) do nothing
      `;
    }

    await ctx.reply("Welcome to Raffle! Tap below to browse items and enter to win.", {
      reply_markup: {
        // Was hardcoded to the placeholder "https://app.example.com" -- a dead domain -- instead
        // of the real deployed Mini App. env.MINIAPP_ORIGIN is the same value already used by
        // cors.ts's miniappCors() to authorize this exact origin's cross-origin API calls, so
        // it's guaranteed to be the real, currently-deployed Mini App URL.
        inline_keyboard: [[{ text: "Open Raffle", web_app: { url: env.MINIAPP_ORIGIN } }]],
      },
    });
  });

  // Telegram Stars payment flow (plan.md Payments -- Wallet Top-Up), the confirmation half of
  // starsProvider (see lib/payments/providers.ts's createRequest, which calls createInvoiceLink
  // with `payload` set to the wallet_topup_requests row's provider_ref -- the value both handlers
  // below use to match an incoming payment back to its request row). Telegram requires an answer
  // to pre_checkout_query within ~10s, so this only does a single indexed lookup, no other work.
  bot.on("pre_checkout_query", async (ctx) => {
    const payload = ctx.preCheckoutQuery.invoice_payload;
    const sql = createDbClient(env);

    const [request] = await sql<WalletTopupRequestRow[]>`
      select * from wallet_topup_requests
      where provider_ref = ${payload} and method = 'stars'
    `;

    if (!request || request.status !== "pending") {
      await ctx.answerPreCheckoutQuery(false, "This top-up request is no longer valid.");
      return;
    }

    await ctx.answerPreCheckoutQuery(true);
  });

  // The real confirmation: Telegram only sends this once payment has actually settled. There is
  // no Bot API endpoint to poll a Stars payment's status after the fact (unlike crypto/IRR, which
  // poll via consumer.ts) -- this webhook IS the confirmation mechanism for Stars.
  bot.on("message:successful_payment", async (ctx) => {
    const payment = ctx.message.successful_payment;
    const payload = payment.invoice_payload;
    // For XTR (Telegram Stars), total_amount is the literal Stars count -- Stars have no
    // smallest-currency-unit subdivision the way real currencies' minor units do.
    const starsCount = payment.total_amount;
    // Telegram's own charge id for this payment -- becomes this row's final provider_ref,
    // matching the migration's column comment ("Telegram successful_payment charge id"),
    // superseding the request-time UUID that was only needed to match the incoming payment.
    const chargeId = payment.telegram_payment_charge_id;

    const sql = createDbClient(env);
    const [request] = await sql<WalletTopupRequestRow[]>`
      select * from wallet_topup_requests
      where provider_ref = ${payload} and method = 'stars'
    `;

    // Not found, or already applied -- Telegram can resend successful_payment updates, and
    // applyTopupConfirmation's own row lock + status re-check is the real idempotency guard, but
    // this avoids even attempting a transaction for the common resend case.
    if (!request || request.status !== "pending") return;

    // Read live from platform_settings (migrations/0007_platform_settings_stars_rate.sql) rather
    // than a frozen code constant, so an admin's Settings-screen update takes effect on the very
    // next payment with no deploy needed -- same precedent as usd_to_toman_rate elsewhere in this
    // codebase. NOTE: Hyperdrive caches read-only SELECT queries by default and does not
    // invalidate on writes elsewhere (e.g. an admin saving a new rate via PUT /admin/settings).
    // Referencing now() in a comment forces Hyperdrive to treat this query as uncacheable, same
    // pattern as adminSettings.ts/platformRate.ts. Do not remove as dead code.
    const [rateRow] = await sql<{ stars_to_usd_rate: string }[]>`
      select stars_to_usd_rate from platform_settings where id = true
      -- cache-bust: now()
    `;
    const starsToUsdRate = rateRow ? Number(rateRow.stars_to_usd_rate) : 0.015;

    const amountUsd = starsCount * starsToUsdRate;
    await applyTopupConfirmation(sql, {
      requestId: request.id,
      method: "stars",
      userId: request.user_id,
      amountUsd,
      providerRef: chargeId,
    });
  });

  return bot;
}

// Cloudflare Workers webhook handler (plan.md: webhooks, not long polling, past hobby scale).
export function createBotWebhookHandler(env: Env) {
  return webhookCallback(createBot(env), "cloudflare-mod");
}
