-- Telegram Stars have no official USD conversion rate published by Telegram (it varies by
-- region/platform cut) -- lib/payments/providers.ts hardcoded STARS_TO_USD_RATE = 0.015 as a
-- rough placeholder (see plan.md Open Questions), the same situation usd_to_toman_rate was in
-- before migrations/0001_init.sql made it an admin-configurable platform setting instead of a
-- code constant. This migration does the same for the Stars rate: moves it into
-- platform_settings so an admin can update it without a deploy, and the bot's
-- successful_payment handler (bot/bot.ts) reads it live from the DB instead of importing a
-- frozen constant.
--
-- Default matches the prior hardcoded value so existing behavior doesn't silently change until
-- an admin explicitly updates it via the Settings screen. numeric(10, 6), not (12, 2) like
-- usd_to_toman_rate -- this rate is a small fraction (e.g. 0.015), not a large whole-ish number,
-- and needs sub-cent precision to avoid rounding every Stars top-up's USD credit.
alter table platform_settings
  add column stars_to_usd_rate numeric(10, 6) not null default 0.015;
