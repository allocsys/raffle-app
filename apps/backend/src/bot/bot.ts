import { Bot, webhookCallback } from "grammy";
import type { Env } from "@/lib/env";
import { createDbClient } from "@/lib/db/client";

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

  return bot;
}

// Cloudflare Workers webhook handler (plan.md: webhooks, not long polling, past hobby scale).
export function createBotWebhookHandler(env: Env) {
  return webhookCallback(createBot(env), "cloudflare-mod");
}
