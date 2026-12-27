// Pure helpers for the Profile (Settings) redesign: identity, sponsor chip,
// balance snapshot, referral summary, member-since, notification prefs.
// Defensive about payload aliases; never throws on junk input.
import type { Sponsor } from "@/lib/sponsor";

export interface TelegramIdentity {
  displayName: string;
  handle: string | null;
  initial: string;
  photoUrl: string | null;
}

export function telegramIdentity(
  user:
    | {
        first_name?: string;
        last_name?: string;
        username?: string;
        photo_url?: string;
      }
    | null
    | undefined,
  guestLabel: string,
): TelegramIdentity {
  const displayName =
    [user?.first_name, user?.last_name].filter(Boolean).join(" ").trim() || guestLabel;
  const photo = typeof user?.photo_url === "string" && /^https:\/\//.test(user.photo_url)
    ? user.photo_url
    : null;
  return {
    displayName,
    handle: user?.username ? `@${user.username}` : null,
    initial: (displayName.charAt(0) || "?").toUpperCase(),
    photoUrl: photo,
  };
}

export type SponsorChip = "loading" | "none" | "pending" | "verified" | "rejected" | "banned" | "unknown";

/** Map GET /api/sponsor/me result to the Profile status chip. */
export function sponsorChipStatus(
  sponsor: Sponsor | null | undefined,
  state: "loading" | "ready" | "error",
): SponsorChip {
  if (state === "loading") return "loading";
  if (state === "error") return "unknown";
  if (!sponsor) return "none";
  switch (sponsor.status) {
    case "approved":
      return "verified";
    case "pending":
      return "pending";
    case "rejected":
      return "rejected";
    case "banned":
      return "banned";
    default:
      return "unknown";
  }
}

function asRecord(v: unknown): Record<string, unknown> {
  return v != null && typeof v === "object" ? (v as Record<string, unknown>) : {};
}
function num(v: unknown): number | null {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

export interface BalanceSnapshot {
  balanceUsd: number;
  pendingCount: number;
}

/** GET /api/wallet -> balance + count of pending/processing transactions. */
export function balanceSnapshot(data: unknown): BalanceSnapshot | null {
  const root = asRecord(data);
  const balance = num(root.balanceUsd ?? root.balance_usd ?? root.balance);
  if (balance == null) return null;
  const txs = Array.isArray(root.transactions) ? root.transactions : [];
  const pendingCount = txs.filter((t) => {
    const s = String(asRecord(t).status ?? "").toLowerCase();
    return s === "pending" || s === "processing";
  }).length;
  return { balanceUsd: balance, pendingCount };
}

export interface ReferralSummary {
  invited: number;
  earnedUsd: number;
}

/** GET /api/referral -> invited count + earnings (same fields Referral screen uses). */
export function referralSummary(data: unknown): ReferralSummary | null {
  const root = asRecord(data);
  const invited = num(root.referredCount ?? root.invitedCount ?? root.referred_count);
  const earned = num(root.earnedUsd ?? root.earned_usd ?? root.earningsUsd);
  if (invited == null && earned == null) return null;
  return { invited: invited ?? 0, earnedUsd: earned ?? 0 };
}

/**
 * Member-since epoch ms from a user payload, if the backend ever exposes it
 * (GET /api/auth/me currently does not — Profile hides the line then).
 */
export function memberSinceMs(data: unknown): number | null {
  const root = asRecord(data);
  const user = asRecord(root.user ?? data);
  const raw =
    user.memberSince ?? user.member_since ?? user.joinedAt ?? user.joined_at ??
    user.createdAt ?? user.created_at;
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return raw < 1e11 ? raw * 1000 : raw;
  }
  if (typeof raw === "string") {
    const t = Date.parse(raw);
    return Number.isFinite(t) ? t : null;
  }
  return null;
}

export interface NotificationPrefs {
  drawResults: boolean;
  walletActivity: boolean;
  marketing: boolean;
}

export const DEFAULT_NOTIFICATION_PREFS: NotificationPrefs = {
  drawResults: true,
  walletActivity: true,
  marketing: false,
};

/** GET /api/me/notification-preferences -> { preferences: {...} } */
export function normalizeNotificationPrefs(data: unknown): NotificationPrefs {
  const root = asRecord(data);
  const p = asRecord(root.preferences ?? data);
  const bool = (v: unknown, fallback: boolean) => (typeof v === "boolean" ? v : fallback);
  return {
    drawResults: bool(p.drawResults ?? p.draw_results, DEFAULT_NOTIFICATION_PREFS.drawResults),
    walletActivity: bool(p.walletActivity ?? p.wallet_activity, DEFAULT_NOTIFICATION_PREFS.walletActivity),
    marketing: bool(p.marketing, DEFAULT_NOTIFICATION_PREFS.marketing),
  };
}
