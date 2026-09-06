-- Backs the wallet top-up flow (plan.md "Payments -- Wallet Top-Up"; previously fully stubbed,
-- see Backend Status: "Still stubbed: ... wallet top-up endpoints"). See
-- apps/backend/src/lib/payments/providers.ts for the provider-agnostic interface this table
-- serves, and apps/backend/src/queues/consumer.ts's poll_payment_confirmation handler for how
-- rows here get promoted into a real credit.
--
-- Deliberately a separate table from wallet_transactions, not a new wallet_transactions row
-- inserted up-front with a 'pending' status -- wallet_transactions has no status column at all
-- (see apps/backend/src/api/routes/wallet.ts's comment: balance is a plain
-- `coalesce(sum(amount_usd), 0)` over every row, no filtering by status), so a pending top-up
-- that hasn't actually been paid/confirmed yet must never land there or it would inflate the
-- user's balance before money has actually arrived. This mirrors the existing `draws` table
-- pattern: a separate row tracks the pending/resolved lifecycle of an event, and only a
-- confirmed outcome gets a corresponding wallet_transactions credit (see executeDraw's
-- drawWinner, which inserts into wallet_transactions only once a winner is decided).
create table wallet_topup_requests (
  id                 uuid primary key default gen_random_uuid(),
  user_id            bigint not null references users(telegram_id),
  -- 'usdt'/'bnb' (crypto, TRC20/BEP20 respectively -- see TopUpDetail.tsx's CRYPTO_ASSETS),
  -- 'stars' (Telegram Stars, Bot API sendInvoice with XTR currency), 'irr' (local Iranian
  -- gateway, see `gateway` column below for which one). Deliberately not reusing
  -- wallet_transactions.type's 'topup_crypto'/'topup_stars'/'topup_irr' enum here -- that enum
  -- is coarser (collapses usdt/bnb into one 'topup_crypto' value) since once credited, the
  -- ledger only needs to know the broad payment rail, not the specific asset; this table needs
  -- the specific asset to know which provider/address to use while the request is still open.
  method             text not null check (method in ('usdt', 'bnb', 'stars', 'irr')),
  status             text not null default 'pending'
                     check (status in ('pending', 'confirmed', 'failed', 'expired')),
  -- Final USD amount actually credited to the wallet -- null until a provider's
  -- checkConfirmation reports back a real figure (crypto: on-chain amount received at
  -- confirmation time, which can differ from what was requested; irr/stars: converted from the
  -- gateway's/Telegram's settlement amount). This is the amount_usd that gets copied into the
  -- resulting wallet_transactions row, not requested_amount below.
  amount_usd         numeric(12, 2),
  -- What the user was shown/asked to pay, in the request's native unit at creation time --
  -- toman for irr, Telegram Stars count for stars. Null for crypto: crypto top-ups are
  -- address-based (user sends however much they want to the shown deposit address), so there's
  -- no requested amount to record up front, only whatever the chain confirms later.
  requested_amount   numeric(12, 2),
  -- Which Iranian gateway ('zarinpal' | 'idpay' | 'zibpay', see plan.md Payments -- Wallet
  -- Top-Up) this irr request used. Null for every other method.
  gateway            text,
  -- Provider's own identifier for this request once known: gateway order/authority id (irr),
  -- on-chain transaction hash (crypto), or Telegram successful_payment charge id (stars).
  -- Null until the provider assigns one, which may happen at createRequest time or only once
  -- checkConfirmation first observes it, depending on the provider.
  provider_ref       text,
  metadata           jsonb not null default '{}',
  created_at         timestamptz not null default now(),
  confirmed_at       timestamptz
);

create index wallet_topup_requests_user_id_idx on wallet_topup_requests(user_id);
