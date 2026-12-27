// Referral codes are opaque per-user codes (users.referral_code), not raw Telegram IDs.
// Legacy `ref_<telegramId>` start params are still accepted for attribution so old links
// keep working, but new links only ever carry the opaque code.

export function generateReferralCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(9));
  return [...bytes]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 12);
}

export type ParsedReferral =
  { kind: "code"; code: string } | { kind: "legacy_id"; telegramId: number } | null;

/** Accepts "ref_<code>", a bare code, or a full startapp/start param value. */
export function parseReferralParam(raw: unknown): ParsedReferral {
  if (typeof raw !== "string") return null;
  const value = raw.trim().replace(/^ref_/, "");
  if (!value) return null;
  if (/^\d{5,}$/.test(value)) {
    const id = Number(value);
    return Number.isSafeInteger(id) ? { kind: "legacy_id", telegramId: id } : null;
  }
  if (/^[a-zA-Z0-9]{6,32}$/.test(value)) return { kind: "code", code: value };
  return null;
}

/**
 * Attribution eligibility: only genuinely new users — account created within the window,
 * no existing referrer, and no prior money/ticket activity. Pure so it is unit-testable;
 * the route feeds it DB facts.
 */
export function isAttributionEligible(input: {
  accountAgeMs: number;
  alreadyReferred: boolean;
  hasActivity: boolean;
  isSelfReferral: boolean;
}): { eligible: boolean; reason?: string } {
  if (input.isSelfReferral) return { eligible: false, reason: "self_referral" };
  if (input.alreadyReferred) return { eligible: false, reason: "already_attributed" };
  if (input.hasActivity) return { eligible: false, reason: "not_new_user" };
  if (input.accountAgeMs > 7 * 24 * 60 * 60 * 1000)
    return { eligible: false, reason: "not_new_user" };
  return { eligible: true };
}
