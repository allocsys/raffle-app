// Notification preferences: which Telegram deliveries a user wants. In-app records are
// always written; a muted category is stored as status 'skipped' and never sent.

export interface NotificationPreferences {
  drawResults: boolean;
  walletActivity: boolean;
  marketing: boolean;
}

export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = {
  drawResults: true,
  walletActivity: true,
  marketing: false,
};

export type NotificationCategory = keyof NotificationPreferences;

export function notificationCategory(type: string): NotificationCategory {
  if (
    type.startsWith("draw_") ||
    type.startsWith("watchlist_") ||
    type === "item_ending" ||
    type === "item_started"
  ) {
    return "drawResults";
  }
  if (type === "announcement" || type.startsWith("marketing") || type.startsWith("promo"))
    return "marketing";
  // topup_*, withdrawal_*, kyc_*, referral_*, first_charge_*, admin_adjustment
  // and anything unknown:
  // money/account activity, on by default.
  return "walletActivity";
}

export function shouldDeliver(type: string, prefs: NotificationPreferences): boolean {
  // A security question about the account itself: muting cannot hide it.
  if (type === "sponsor_claim_request") return true;
  return prefs[notificationCategory(type)];
}

/** Validate a partial preferences update; unknown keys / non-booleans are rejected. */
export function parsePreferencesUpdate(
  body: Record<string, unknown>,
): { ok: true; value: Partial<NotificationPreferences> } | { ok: false; error: string } {
  const allowed: (keyof NotificationPreferences)[] = ["drawResults", "walletActivity", "marketing"];
  const value: Partial<NotificationPreferences> = {};
  for (const [key, v] of Object.entries(body)) {
    if (!allowed.includes(key as keyof NotificationPreferences)) {
      return { ok: false, error: "invalid_preferences" };
    }
    if (typeof v !== "boolean") return { ok: false, error: "invalid_preferences" };
    value[key as keyof NotificationPreferences] = v;
  }
  if (Object.keys(value).length === 0) return { ok: false, error: "invalid_preferences" };
  return { ok: true, value };
}
