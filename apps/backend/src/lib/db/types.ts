// Mirrors migrations/0001_init.sql and subsequent migrations. Hand-kept in sync for now — no query-builder/codegen wired
// up yet (tracked alongside the other open infra items in plan.md).

export interface UserRow {
  telegram_id: string; // bigint comes back as string from postgres.js by default
  username: string | null;
  first_name: string | null;
  last_name: string | null;
  language_code: string | null;
  referred_by: string | null;
  kyc_status: "none" | "pending" | "verified" | "rejected";
  created_at: Date;
}

export interface ItemRow {
  id: string;
  title: string;
  description: string;
  image_url: string | null;
  value_usd: string; // numeric comes back as string from postgres.js by default
  ticket_price_usd: string;
  margin_pct: string;
  ticket_count: number;
  tickets_sold: number;
  reroll_threshold: number;
  status: "open" | "drawing" | "sold_out" | "completed" | "rerolled" | "refunded";
  is_paused: boolean; // migrations/0005_items_is_paused.sql -- separate axis from `status`, see that file's header comment
  ends_at: Date;
  created_at: Date;
}

export interface TicketRow {
  id: string;
  item_id: string;
  user_id: string;
  ticket_number: number;
  created_at: Date;
}

export interface WatchlistItemRow {
  user_id: string; // bigint comes back as string from postgres.js by default
  item_id: string;
  created_at: Date;
}

export type WalletTransactionType =
  | "topup_crypto"
  | "topup_stars"
  | "topup_irr"
  | "ticket_purchase"
  | "refund"
  | "payout"
  | "referral_bonus"
  | "first_charge_bonus";

export interface WalletTransactionRow {
  id: string;
  user_id: string;
  amount_usd: string;
  type: WalletTransactionType;
  reference_id: string | null;
  metadata: Record<string, unknown>;
  created_at: Date;
}

export interface WalletTopupRequestRow {
  id: string;
  user_id: string;
  method: "usdt" | "bnb" | "stars" | "irr";
  status: "pending" | "confirmed" | "failed" | "expired";
  amount_usd: string | null; // numeric comes back as string from postgres.js by default
  requested_amount: string | null; // numeric comes back as string from postgres.js by default
  gateway: string | null;
  provider_ref: string | null;
  metadata: Record<string, unknown>;
  created_at: Date;
  confirmed_at: Date | null;
}

export interface DrawRow {
  id: string;
  item_id: string;
  winning_ticket_number: number | null;
  winner_user_id: string | null;
  seed: string;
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
  created_at: Date;
  last_login_at: Date | null;
}

export interface PlatformSettingsRow {
  usd_to_toman_rate: string;
  default_ticket_price_usd: string;
  default_margin_pct: string;
  stars_to_usd_rate: string; // migrations/0007_platform_settings_stars_rate.sql
  updated_at: Date;
  updated_by: string | null; // admins.id -- see migrations/0004_platform_settings_updated_by.sql
}
