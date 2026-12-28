// Item 24: delivery staleness TTL per notification type.
//
// A notification that could not be delivered promptly (instance asleep,
// Telegram outage, long broadcast queue) must not arrive late when its
// content is no longer true or useful: an "ending soon" alert after the
// item ended, a day-old broadcast, etc. Each notification gets an
// expires_at at enqueue time (migration 0016); at delivery the consumer
// re-checks expiry (and, for watchlist alerts, the item's live state)
// and marks expired rows 'skipped' instead of sending. The in-app
// record remains visible in the inbox either way -- only the Telegram
// push is suppressed. Draw results and money/account notices get long
// TTLs because they stay true; time-boxed alerts get short ones.

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

export const NOTIFICATION_TTL_MS: Record<string, number> = {
  // Time-boxed item alerts: worthless once the moment passes. The
  // consumer additionally checks the item is still live/unpaused.
  watchlist_ending_soon: 1 * HOUR,
  item_ending: 1 * HOUR,
  watchlist_almost_full: 6 * HOUR,
  item_started: 6 * HOUR,
  // Matches the request's own lifetime (lib/sponsorClaim.ts).
  sponsor_claim_request: 48 * HOUR,
  // Broadcasts/marketing: stale after a day.
  announcement: 1 * DAY,
  // Draw outcomes stay true and important for a week.
  draw_won: 7 * DAY,
  draw_completed: 7 * DAY,
  draw_rerolled: 7 * DAY,
  draw_refunded: 7 * DAY,
};

export const DEFAULT_NOTIFICATION_TTL_MS = 7 * DAY;
/** Money/account notices (topup_*, withdrawal_*, kyc_*, referral_*,
 *  admin_adjustment, account_*) stay relevant longest. */
export const MONEY_NOTIFICATION_TTL_MS = 30 * DAY;

const MONEY_PREFIXES = [
  "topup_",
  "withdrawal_",
  "kyc_",
  "referral_",
  "account_",
  "sponsor_",
  "campaign_",
];

export function notificationTtlMs(type: string): number {
  const exact = NOTIFICATION_TTL_MS[type];
  if (exact !== undefined) return exact;
  if (type.startsWith("marketing") || type.startsWith("promo")) return 1 * DAY;
  if (type.startsWith("watchlist_")) return 6 * HOUR;
  if (type.startsWith("draw_")) return 7 * DAY;
  if (type === "admin_adjustment" || MONEY_PREFIXES.some((p) => type.startsWith(p))) {
    return MONEY_NOTIFICATION_TTL_MS;
  }
  return DEFAULT_NOTIFICATION_TTL_MS;
}

export function notificationExpiresAt(type: string, now: Date = new Date()): Date {
  return new Date(now.getTime() + notificationTtlMs(type));
}

export interface StalenessFacts {
  type: string;
  createdAt: Date | string;
  expiresAt?: Date | string | null;
}

/**
 * True when delivering now would be stale. Uses the stored expires_at
 * when present; rows created before migration 0016 (expires_at null)
 * fall back to created_at + TTL(type), so old pending rows expire too.
 */
export function isStaleNotification(facts: StalenessFacts, now: Date = new Date()): boolean {
  const expiresAt = facts.expiresAt
    ? new Date(facts.expiresAt).getTime()
    : new Date(facts.createdAt).getTime() + notificationTtlMs(facts.type);
  return Number.isFinite(expiresAt) && expiresAt <= now.getTime();
}

/**
 * Watchlist alerts are also stale when the item state they describe no
 * longer holds, even inside their TTL: item ended/resolved/paused, or
 * (almost-full) the threshold has been reached.
 */
export function isWatchlistAlertStale(
  type: string,
  item: {
    status: string;
    isPaused: boolean;
    endsAt: Date | string;
    ticketsSold: number;
    rerollThreshold: number;
  } | null,
  now: Date = new Date(),
): boolean {
  if (!type.startsWith("watchlist_")) return false;
  if (!item) return true; // item deleted: alert can only mislead
  if (item.status !== "open" || item.isPaused) return true;
  if (new Date(item.endsAt).getTime() <= now.getTime()) return true;
  if (type === "watchlist_almost_full" && item.ticketsSold >= item.rerollThreshold) {
    return true;
  }
  return false;
}
