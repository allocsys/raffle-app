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
