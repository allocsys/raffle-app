// Item 22: explicit column lists -- no star projections in src.
// Every query names the columns it reads, so adding a column to a table
// can never silently widen a response, leak a new field, or break a
// join with duplicate column names. Lists mirror lib/db/types.ts row
// shapes (migrations 0001-0016); response shapes are unchanged.
//
// The shared item list deliberately EXCLUDES draw_seed_secret: only the
// draw executor (queues/consumer.ts, ITEM_COLUMNS_WITH_SECRET) may read
// the commit-reveal secret. Public/admin item reads previously fetched
// it via a star projection and merely didn't serialise it.

import type postgres from "postgres";
import type { DbClient } from "@/lib/db/client";

type Sql = DbClient | postgres.TransactionSql;

/** `a, b, c` or `alias.a, alias.b, alias.c` fragment for a column list. */
export function columnList(sql: Sql, columns: readonly string[], alias?: string) {
  const parts = columns.map((column) =>
    alias ? sql`${sql(alias)}.${sql(column)}` : sql`${sql(column)}`,
  );
  return parts.reduce((acc, part) => sql`${acc}, ${part}`);
}

export const ITEM_COLUMNS = [
  "id",
  "title",
  "description",
  "image_url",
  "value_usd",
  "ticket_price_usd",
  "margin_pct",
  "ticket_count",
  "tickets_sold",
  "reroll_threshold",
  "status",
  "is_paused",
  "category",
  "tags",
  "is_featured",
  "featured_at",
  "starts_at",
  "view_count",
  "draw_seed_hash",
  "ends_at",
  "created_at",
] as const;

export const ITEM_COLUMNS_WITH_SECRET = [...ITEM_COLUMNS, "draw_seed_secret"] as const;

export function itemColumns(sql: Sql, alias?: string) {
  return columnList(sql, ITEM_COLUMNS, alias);
}

export const TOPUP_COLUMNS = [
  "id",
  "user_id",
  "method",
  "status",
  "amount_usd",
  "requested_amount",
  "gateway",
  "provider_ref",
  "provider_charge_id",
  "manual_method",
  "reference_note",
  "receipt_url",
  "quoted_rate",
  "quoted_amount_usd",
  "currency",
  "amount_rial",
  "locked_rate_toman_per_usd",
  "expires_at",
  "poll_attempts",
  "reviewed_by",
  "reviewed_at",
  "review_note",
  "metadata",
  "created_at",
  "confirmed_at",
] as const;

export function topupColumns(sql: Sql, alias?: string) {
  return columnList(sql, TOPUP_COLUMNS, alias);
}

export const WITHDRAWAL_COLUMNS = [
  "id",
  "user_id",
  "amount_usd",
  "currency",
  "amount_rial",
  "locked_rate_toman_per_usd",
  "usd_held",
  "method",
  "destination",
  "note",
  "status",
  "idempotency_key",
  "reviewed_by",
  "reviewed_at",
  "review_note",
  "created_at",
] as const;

export function withdrawalColumns(sql: Sql, alias?: string) {
  return columnList(sql, WITHDRAWAL_COLUMNS, alias);
}

export const KYC_COLUMNS = [
  "id",
  "user_id",
  "full_name",
  "date_of_birth",
  "document_type",
  "document_url",
  "document_reference",
  "document_file_name",
  "document_sha256",
  "note",
  "status",
  "reviewed_by",
  "reviewed_at",
  "review_note",
  "created_at",
] as const;

export function kycColumns(sql: Sql, alias?: string) {
  return columnList(sql, KYC_COLUMNS, alias);
}

export const ADMIN_COLUMNS = [
  "id",
  "username",
  "email",
  "password_hash",
  "password_salt",
  "password_iterations",
  "is_enabled",
  "created_at",
  "last_login_at",
] as const;

export function adminColumns(sql: Sql, alias?: string) {
  return columnList(sql, ADMIN_COLUMNS, alias);
}

export const PLATFORM_SETTINGS_COLUMNS = [
  "id",
  "usd_to_toman_rate",
  "default_ticket_price_usd",
  "default_margin_pct",
  "stars_to_usd_rate",
  "referral_bonus_usd",
  "payment_instructions",
  "support_url",
  "support_username",
  "terms_url",
  "updated_at",
  "updated_by",
] as const;

export function platformSettingsColumns(sql: Sql, alias?: string) {
  return columnList(sql, PLATFORM_SETTINGS_COLUMNS, alias);
}

export const NOTIFICATION_PREFERENCE_COLUMNS = [
  "user_id",
  "draw_results",
  "wallet_activity",
  "marketing",
  "updated_at",
] as const;

export function notificationPreferenceColumns(sql: Sql, alias?: string) {
  return columnList(sql, NOTIFICATION_PREFERENCE_COLUMNS, alias);
}

export const WALLET_TRANSACTION_COLUMNS = [
  "id",
  "user_id",
  "amount_usd",
  "type",
  "reference_id",
  "idempotency_key",
  "metadata",
  "created_at",
] as const;

export function walletTransactionColumns(sql: Sql, alias?: string) {
  return columnList(sql, WALLET_TRANSACTION_COLUMNS, alias);
}
