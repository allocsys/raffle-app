-- Minimum rial amount raised to 100,000 rials (Joe, 27 Dec 2026).
-- NOT VALID so any earlier smaller test rows cannot block boot; new rows are checked.
alter table wallet_topup_requests
  drop constraint if exists wallet_topup_requests_amount_rial_bounds_check;
alter table wallet_topup_requests
  add constraint wallet_topup_requests_amount_rial_bounds_check check (
    amount_rial is null or (amount_rial >= 100000 and amount_rial <= 1000000000000)
  ) not valid;
alter table withdrawal_requests
  drop constraint if exists withdrawal_requests_amount_rial_bounds_check;
alter table withdrawal_requests
  add constraint withdrawal_requests_amount_rial_bounds_check check (
    amount_rial is null or (amount_rial >= 100000 and amount_rial <= 1000000000000)
  ) not valid;
