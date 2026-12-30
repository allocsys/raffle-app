// Item 22: explicit column lists -- no star projections in src.
// Every query names the columns it reads, so adding a column to a table
// can never silently widen a response, leak a new field, or break a
// join with duplicate column names. Lists mirror lib/db/types.ts row
// shapes (migrations 0001-0018); response shapes are unchanged.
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
  "ticket_price_toman",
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
  "sponsor_id",
  "campaign_id",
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
  "ticket_price_toman",
  "usd_rate_auto",
  "usd_rate_synced_at",
  "default_ticket_price_usd",
  "default_margin_pct",
  "stars_to_usd_rate",
  "referral_bonus_usd",
  "min_deposit_usd",
  "min_deposit_toman",
  "referral_tier_bronze_min",
  "referral_tier_silver_min",
  "referral_tier_gold_min",
  "referral_tier_bronze_bps",
  "referral_tier_silver_bps",
  "referral_tier_gold_bps",
  "bundle5_discount_bps",
  "bundle10_discount_bps",
  "payment_instructions",
  "support_url",
  "support_username",
  "terms_url",
  "sponsor_margin_pct",
  "sponsor_share_bps",
  "sponsor_min_prize_usd",
  "sponsor_max_prize_usd",
  "sponsor_new_max_prize_usd",
  "sponsor_new_weekly_cap",
  "sponsor_weekly_cap",
  "sponsor_min_duration_days",
  "sponsor_max_duration_days",
  "sponsor_escrow_expiry_hours",
  "sponsor_listing_fee_usd",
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

export const SPONSOR_COLUMNS = [
  "id",
  "user_id",
  "channel_id",
  "channel_username",
  "channel_title",
  "avatar_url",
  "avatar_file_id",
  "subscriber_count",
  "status",
  "verify_method",
  "verification_code",
  "verification_code_expires_at",
  "bot_verified_at",
  "verified_at",
  "reverify_required",
  "first_successful_draw_at",
  "reviewed_by",
  "reviewed_at",
  "review_note",
  "banned_at",
  "ban_reason",
  "created_at",
  "updated_at",
] as const;

export function sponsorColumns(sql: Sql, alias?: string) {
  return columnList(sql, SPONSOR_COLUMNS, alias);
}

export const CAMPAIGN_COLUMNS = [
  "id",
  "sponsor_id",
  "item_id",
  "title",
  "description",
  "image_url",
  "prize_value_usd",
  "duration_days",
  "requested_starts_at",
  "category",
  "tags",
  "status",
  "margin_pct",
  "share_bps",
  "ticket_price_usd",
  "ticket_count",
  "reroll_threshold",
  "listing_fee_usd",
  "escrow_status",
  "escrow_amount_usd",
  "escrow_method",
  "escrow_receipt_reference",
  "escrow_receipt_url",
  "escrow_submitted_at",
  "escrow_reviewed_by",
  "escrow_reviewed_at",
  "escrow_review_note",
  "escrow_locked_at",
  "escrow_expires_at",
  "reviewed_by",
  "reviewed_at",
  "review_note",
  "approved_at",
  "end_requested_at",
  "cancelled_at",
  "settlement_status",
  "revenue_usd",
  "reimbursement_usd",
  "sponsor_share_usd",
  "platform_share_usd",
  "winner_user_id",
  "settled_at",
  "share_held_reason",
  "share_released_at",
  "share_released_by",
  "created_at",
  "updated_at",
] as const;

export function campaignColumns(sql: Sql, alias?: string) {
  return columnList(sql, CAMPAIGN_COLUMNS, alias);
}
