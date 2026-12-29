// Canonical item economics. ALL counts here are ticket counts (never percents).
// Audit P0-1: reroll_threshold used to be stored as a whole percent (e.g. 87) and compared
// against a ticket count, so big items rerolled after ~87 tickets and small items never did.

/** Round to whole cents; money columns are numeric(12,2). */
export function roundUsd(amount: number): number {
  return Math.round((amount + Number.EPSILON) * 100) / 100;
}

/**
 * Default total ticket count: enough sales at ticketPriceUsd to cover value + margin.
 * Divides by ticket price (the old derivation assumed $1 tickets).
 * e.g. value $999, margin 15%, price $1 -> ceil(1148.85) = 1149.
 *      value $999, margin 15%, price $5 -> ceil(229.77) = 230.
 */
export function deriveTicketCount(
  valueUsd: number,
  marginPct: number,
  ticketPriceUsd: number,
): number {
  return Math.ceil((valueUsd * (1 + marginPct / 100)) / ticketPriceUsd);
}

/**
 * Required ticket count (reroll threshold): minimum sales whose revenue covers the payout
 * value itself. e.g. value $999 at $1 -> 999 tickets; at $5 -> 200 tickets.
 * A deadline draw ("reroll") only proceeds at/above this count; below it, full refund.
 */
export function requiredTicketCount(valueUsd: number, ticketPriceUsd: number): number {
  return Math.ceil(valueUsd / ticketPriceUsd);
}

// E5 referral tiers + E6 bundles (plan.md expansion). Pure math, cents-exact.
export interface ReferralTierSettings {
  bronzeMinActiveBuyers: number;
  silverMinActiveBuyers: number;
  goldMinActiveBuyers: number;
  bronzeBps: number;
  silverBps: number;
  goldBps: number;
}
export interface BundleSettings {
  bundle5DiscountBps: number;
  bundle10DiscountBps: number;
}
export type ReferralTier = "none" | "bronze" | "silver" | "gold";
export function referralTierFor(
  activeBuyers: number,
  s: ReferralTierSettings,
): { tier: ReferralTier; bps: number } {
  if (activeBuyers >= s.goldMinActiveBuyers) return { tier: "gold", bps: s.goldBps };
  if (activeBuyers >= s.silverMinActiveBuyers) return { tier: "silver", bps: s.silverBps };
  if (activeBuyers >= s.bronzeMinActiveBuyers) return { tier: "bronze", bps: s.bronzeBps };
  return { tier: "none", bps: 0 };
}
/** Bonus floored to whole cents: never credit a fraction of a cent. */
export function referralTierBonusUsd(spendUsd: number, bps: number): number {
  return Math.floor((Math.round(spendUsd * 100) * bps) / 10000) / 100;
}
export function bundleDiscountBps(quantity: number, s: BundleSettings): number {
  return quantity === 5 ? s.bundle5DiscountBps : quantity === 10 ? s.bundle10DiscountBps : 0;
}
/** Actual paid for a bundle; threshold/revenue math must use this paid amount. */
export function bundlePriceUsd(
  ticketPriceUsd: number,
  quantity: number,
  discountBps: number,
): number {
  return roundUsd((ticketPriceUsd * quantity * (10000 - discountBps)) / 10000);
}
/** Refund clawback: unspent bonus only, never drive referrer balance negative. */
export function referralClawbackUsd(bonusUsd: number, referrerBalanceUsd: number): number {
  return Math.min(bonusUsd, Math.max(0, Math.floor(referrerBalanceUsd * 100) / 100));
}
export function referralSettingsFromRow(
  r: Record<string, unknown>,
): ReferralTierSettings & BundleSettings {
  const n = (k: string) => Number(r[k] ?? 0);
  return {
    bronzeMinActiveBuyers: n("referral_tier_bronze_min"),
    silverMinActiveBuyers: n("referral_tier_silver_min"),
    goldMinActiveBuyers: n("referral_tier_gold_min"),
    bronzeBps: n("referral_tier_bronze_bps"),
    silverBps: n("referral_tier_silver_bps"),
    goldBps: n("referral_tier_gold_bps"),
    bundle5DiscountBps: n("bundle5_discount_bps"),
    bundle10DiscountBps: n("bundle10_discount_bps"),
  };
}
