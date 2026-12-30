// E3 live draw countdown + winner reveal: pure state mapping (plan.md Expansion).
// Reveal only a persisted outcome: a completed draw WITH a winning ticket.
// Anything else is an honest non-reveal state -- never a fake winner.
export const FINAL_HOUR_MS = 3600_000;

export function formatMmSs(msRemaining: number): string {
  const total = Math.max(0, Math.ceil(msRemaining / 1000));
  const mm = Math.floor(total / 60);
  const ss = total % 60;
  return `${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
}

/** Final-hour mm:ss countdown; server endsAt is truth, client clock only displays. */
export function finalHourCountdown(msRemaining: number): string | null {
  if (!Number.isFinite(msRemaining) || msRemaining <= 0 || msRemaining > FINAL_HOUR_MS) return null;
  return formatMmSs(msRemaining);
}

export type DrawRevealState =
  | "drawing" // queued/running/sold_out early draw: spinner, no winner
  | "reveal" // completed or rerolled + persisted winning ticket
  | "rerolled"
  | "refunded";

export interface DrawOutcomeLike {
  status?: string | null;
  winningTicketNumber?: number | null;
}

export function mapDrawState(data: DrawOutcomeLike | null | undefined): DrawRevealState {
  const status = (data?.status ?? "").toLowerCase();
  const hasTicket = data?.winningTicketNumber != null && Number.isFinite(data.winningTicketNumber);
  // An under-sold ("rerolled") draw still has a real winner once a ticket is persisted.
  if (status === "rerolled" || status === "reroll") return hasTicket ? "reveal" : "rerolled";
  if (status === "refunded" || status === "refund") return "refunded";
  if (
    (status === "completed" || status === "complete" || status === "drawn" || status === "settled") &&
    hasTicket
  ) {
    return "reveal";
  }
  // pending / drawing / sold_out / completed-without-ticket / unknown: still drawing.
  return "drawing";
}

/** Winners-wall masking: first name + last initial, never a raw id/full name. */
export function maskWinnerName(name: string): string {
  const full = (name ?? "").trim();
  // "Sara Ahmadi (@s***)": shorten the name and keep the handle, masked.
  const withHandle = /^(.+?)\s*\(@([^)])[^)]*\)$/.exec(full);
  if (withHandle) {
    const shortName = maskWinnerName(withHandle[1]);
    const handle = `@${withHandle[2]}***`;
    return shortName ? `${shortName} (${handle})` : handle;
  }
  const trimmed = full;
  if (!trimmed || /^#?\d+$/.test(trimmed)) return "";
  const [first, ...rest] = trimmed.split(/\s+/);
  return rest.length > 0 ? `${first} ${rest[0].charAt(0)}.` : first;
}

export function maskedWinnerLabel(
  data: { winnerFirstName?: string | null; winnerUsername?: string | null },
  anonymous: string,
): string {
  const byName = data.winnerFirstName ? maskWinnerName(data.winnerFirstName) : "";
  if (byName) return byName;
  const username = (data.winnerUsername ?? "").replace(/^@/, "").trim();
  if (username && !/^\d+$/.test(username)) return `@${username.slice(0, 3)}•••`;
  return anonymous;
}
