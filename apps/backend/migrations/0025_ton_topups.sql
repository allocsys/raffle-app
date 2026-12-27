-- TON top-ups: the user sends TON to the platform's deposit address with the
-- request's comment (stored in provider_ref); the backend credits it on-chain.
alter table wallet_topup_requests drop constraint if exists wallet_topup_requests_method_check;
alter table wallet_topup_requests add constraint wallet_topup_requests_method_check
  check (method in ('usdt', 'bnb', 'stars', 'irr', 'manual', 'ton'));
create unique index if not exists wallet_topup_ton_comment_uidx
  on wallet_topup_requests (provider_ref) where method = 'ton';
