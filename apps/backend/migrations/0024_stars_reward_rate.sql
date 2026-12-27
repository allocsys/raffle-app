-- Telegram rewards developers 0.013 USD per Star (Bot Developer Terms 6.2.4);
-- the 0.015 seed over-credited wallets. Admin-chosen rates are left alone.
alter table platform_settings alter column stars_to_usd_rate set default 0.013;
update platform_settings set stars_to_usd_rate = 0.013 where stars_to_usd_rate = 0.015;
