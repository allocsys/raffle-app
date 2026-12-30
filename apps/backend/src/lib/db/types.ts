// Mirrors migrations 0001-0018. Hand-kept in sync (no codegen wired up yet).

export interface UserRow {
  telegram_id: string; // bigint comes back as string from postgres.js by default
  username: string | null;
  first_name: string | null;
  last_name: string | null;
  language_code: string | null;
  referred_by: string | null;
  referral_code: string | null;
  kyc_status: "none" | "pending" | "verified" | "rejected";
  /** Migration 0013 responsible-play limits; null = no limit. */
  daily_deposit_limit_usd: string | null;
  daily_ticket_spend_limit_usd: string | null;
  /** Migration 0014 admin ban state; banned_at null = not banned. */
  banned_at: Date | null;
  ban_reason: string | null;
  created_at: Date;
}

export interface ItemRow {
  id: string;
  title: string;
  description: string;
  image_url: string | null;
  value_usd: string;
  ticket_price_usd: string;
  ticket_price_toman: number | null;
  margin_pct: string;
  ticket_count: number;
  tickets_sold: number;
  /** Canonical unit: required TICKET COUNT to cover payout (migration 0009). Never a percent. */
  reroll_threshold: number;
  status: "open" | "drawing" | "sold_out" | "completed" | "rerolled" | "refunded";
  is_paused: boolean;
  category: string | null;
  tags: string[];
  is_featured: boolean;
  featured_at: Date | null;
  starts_at: Date | null;
  view_count: string; // bigint comes back as string
  draw_seed_hash: string | null;
  /** Only selected by the draw executor (ITEM_COLUMNS_WITH_SECRET, item 22);
   *  undefined on every other item read. Never serialised. */
  draw_seed_secret?: string | null;
  ends_at: Date;
  created_at: Date;
  /** Migration 0018 Raffle Hub link; both null for platform items. */
  sponsor_id: string | null;
  campaign_id: string | null;
}

export interface TicketRow {
  id: string;
  item_id: string;
  user_id: string;
  ticket_number: number;
  created_at: Date;
}

export interface WatchlistItemRow {
  user_id: string;
  item_id: string;
  created_at: Date;
}

export type WalletTransactionType =
  | "topup_crypto"
  | "topup_stars"
  | "topup_irr"
  | "topup_manual"
  | "ticket_purchase"
  | "refund"
  | "payout"
  | "referral_bonus"
  | "first_charge_bonus"
  | "withdrawal_hold"
  | "withdrawal_refund"
  | "admin_adjustment"
  /** Migration 0018 Raffle Hub escrow/settlement movements (reference_id = campaign id). */
  | "escrow_hold"
  | "escrow_release"
  | "escrow_payout"
  | "sponsor_share"
  | "listing_fee";

export interface WalletTransactionRow {
  id: string;
  user_id: string;
  amount_usd: string;
  type: WalletTransactionType;
  reference_id: string | null;
  idempotency_key: string | null;
  metadata: Record<string, unknown>;
  created_at: Date;
}

export interface WalletTopupRequestRow {
  id: string;
  user_id: string;
  method: "usdt" | "bnb" | "stars" | "irr" | "manual" | "ton";
  status: "pending" | "confirmed" | "failed" | "expired" | "rejected";
  amount_usd: string | null;
  requested_amount: string | null;
  gateway: string | null;
  provider_ref: string | null;
  provider_charge_id: string | null;
  manual_method: string | null;
  reference_note: string | null;
  receipt_url: string | null;
  quoted_rate: string | null;
  quoted_amount_usd: string | null;
  /** Migration 0011: 'USD' default; 'IRR' rows carry amount_rial + locked rate. */
  currency: string;
  amount_rial: string | null; // bigint comes back as string
  locked_rate_toman_per_usd: string | null;
  expires_at: Date | null;
  poll_attempts: number;
  reviewed_by: string | null;
  reviewed_at: Date | null;
  review_note: string | null;
  metadata: Record<string, unknown>;
  created_at: Date;
  confirmed_at: Date | null;
}

export interface WithdrawalRequestRow {
  id: string;
  user_id: string;
  amount_usd: string;
  /** Migration 0011: 'USD' default; 'IRR' rows carry amount_rial + locked rate + usd_held. */
  currency: string;
  amount_rial: string | null; // bigint comes back as string
  locked_rate_toman_per_usd: string | null;
  usd_held: string | null;
  method: string;
  destination: string;
  note: string | null;
  status: "pending" | "paid" | "rejected" | "cancelled";
  idempotency_key: string | null;
  reviewed_by: string | null;
  reviewed_at: Date | null;
  review_note: string | null;
  created_at: Date;
}

export interface KycSubmissionRow {
  id: string;
  user_id: string;
  full_name: string | null;
  date_of_birth: Date | string | null;
  document_type: string;
  document_url: string | null;
  document_reference: string | null;
  document_file_name: string | null;
  document_sha256: string | null;
  note: string | null;
  status: "pending" | "approved" | "rejected";
  reviewed_by: string | null;
  reviewed_at: Date | null;
  review_note: string | null;
  created_at: Date;
}

export interface DrawRow {
  id: string;
  item_id: string;
  winning_ticket_number: number | null;
  winner_user_id: string | null;
  seed: string;
  seed_hash: string | null;
  transcript: Record<string, unknown> | null;
  status: "pending" | "completed" | "rerolled";
  created_at: Date;
  completed_at: Date | null;
}

export interface AdminRow {
  id: string;
  username: string;
  email: string | null;
  password_hash: string;
  password_salt: string;
  password_iterations: number;
  is_enabled: boolean;
  created_at: Date;
  last_login_at: Date | null;
}

export interface PlatformSettingsRow {
  usd_to_toman_rate: string;
  usd_rate_auto: boolean;
  usd_rate_synced_at: Date | null;
  default_ticket_price_usd: string;
  ticket_price_toman: number;
  default_margin_pct: string;
  stars_to_usd_rate: string;
  referral_bonus_usd: string;
  min_deposit_usd: string;
  min_deposit_toman: number;
  /** Migration 0022 E5/E6. */
  referral_tier_bronze_min: number;
  referral_tier_silver_min: number;
  referral_tier_gold_min: number;
  referral_tier_bronze_bps: number;
  referral_tier_silver_bps: number;
  referral_tier_gold_bps: number;
  bundle5_discount_bps: number;
  bundle10_discount_bps: number;
  /** Migration 0013 admin payment/support config; empty/null until admin sets. */
  payment_instructions: Record<string, string>;
  support_url: string | null;
  support_username: string | null;
  terms_url: string | null;
  /** Migration 0018 Raffle Hub sponsor economics + limits. */
  sponsor_margin_pct: string;
  sponsor_share_bps: number;
  sponsor_min_prize_usd: string;
  sponsor_max_prize_usd: string;
  sponsor_new_max_prize_usd: string;
  sponsor_new_weekly_cap: number;
  sponsor_weekly_cap: number;
  sponsor_min_duration_days: number;
  sponsor_max_duration_days: number;
  sponsor_escrow_expiry_hours: number;
  sponsor_listing_fee_usd: string;
  updated_at: Date;
  updated_by: string | null;
}

export interface NotificationPreferencesRow {
  user_id: string;
  draw_results: boolean;
  wallet_activity: boolean;
  marketing: boolean;
  updated_at: Date;
}

export interface NotificationRow {
  id: string;
  user_id: string;
  type: string;
  title: string;
  body: string;
  metadata: Record<string, unknown>;
  status: "pending" | "sending" | "sent" | "failed" | "skipped";
  attempts: number;
  /** Migration 0013 server-side read-state; null = unread. */
  read_at: Date | null;
  created_at: Date;
  sent_at: Date | null;
  /** Migration 0016 delivery staleness deadline (item 24); null only on
   *  pre-0016 rows (delivery falls back to created_at + per-type TTL). */
  expires_at: Date | null;
}

/** Migration 0018 Raffle Hub: a user who applied with a Telegram channel. */
export interface SponsorRow {
  id: string;
  user_id: string;
  channel_id: string | null; // bigint comes back as string
  channel_username: string;
  channel_title: string | null;
  avatar_url: string | null;
  avatar_file_id: string | null;
  subscriber_count: string | null; // bigint comes back as string
  status: "pending" | "verified" | "rejected" | "banned";
  verify_method: "manual" | "bot_admin" | "code" | null;
  verification_code: string | null;
  verification_code_expires_at: Date | null;
  bot_verified_at: Date | null;
  verified_at: Date | null;
  reverify_required: boolean;
  first_successful_draw_at: Date | null;
  reviewed_by: string | null;
  reviewed_at: Date | null;
  review_note: string | null;
  banned_at: Date | null;
  ban_reason: string | null;
  created_at: Date;
  updated_at: Date;
}

/** Migration 0018 Raffle Hub: a sponsor's proposed raffle, escrow to settlement. */
export interface CampaignRow {
  id: string;
  sponsor_id: string;
  item_id: string | null;
  title: string;
  description: string;
  image_url: string | null;
  prize_value_usd: string;
  duration_days: number;
  requested_starts_at: Date | null;
  category: string | null;
  tags: string[];
  status:
    | "pending_review"
    | "awaiting_escrow"
    | "rejected"
    | "cancelled"
    | "expired"
    | "live"
    | "settled"
    | "refunded"
    | "voided";
  /** Economics snapshot taken at approval; null until then. */
  margin_pct: string | null;
  share_bps: number | null;
  ticket_price_usd: string | null;
  ticket_count: number | null;
  reroll_threshold: number | null;
  listing_fee_usd: string;
  escrow_status:
    | "none"
    | "awaiting"
    | "pending_review"
    | "locked"
    | "released"
    | "paid_out"
    | "held"
    | "expired";
  escrow_amount_usd: string | null;
  escrow_method: "wallet" | "manual" | null;
  escrow_receipt_reference: string | null;
  escrow_receipt_url: string | null;
  escrow_submitted_at: Date | null;
  escrow_reviewed_by: string | null;
  escrow_reviewed_at: Date | null;
  escrow_review_note: string | null;
  escrow_locked_at: Date | null;
  escrow_expires_at: Date | null;
  reviewed_by: string | null;
  reviewed_at: Date | null;
  review_note: string | null;
  approved_at: Date | null;
  end_requested_at: Date | null;
  cancelled_at: Date | null;
  settlement_status: "none" | "settled" | "held" | "released";
  revenue_usd: string | null;
  reimbursement_usd: string | null;
  sponsor_share_usd: string | null;
  platform_share_usd: string | null;
  winner_user_id: string | null;
  settled_at: Date | null;
  share_held_reason: string | null;
  share_released_at: Date | null;
  share_released_by: string | null;
  created_at: Date;
  updated_at: Date;
}
