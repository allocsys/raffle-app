// Commit-reveal draw fairness.
// At item creation the server generates a 256-bit seed and publishes only SHA-256(seed)
// (items.draw_seed_hash, exposed in the item API before sales close). At draw time the seed
// is revealed (draws.seed + transcript) and anyone can verify:
//   sha256(seed) == published hash, and
//   winningTicketNumber == selectWinningTicket(seed, itemId, ticketsSold)  (1-based)
// Residual trust: the operator generates the seed and could, in principle, grind seeds at
// creation time before publishing the hash; the commitment prevents changing the seed after
// seeing sales, which is the audit finding. A VRF/external beacon would remove the rest.

const encoder = new TextEncoder();

export function generateDrawSeed(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(input));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Unbiased selection in 1..ticketsSold via rejection sampling over SHA-256 output:
 * take 64-bit chunks; reject chunks in the incomplete final residue class so every
 * ticket has exactly equal probability (no modulo bias).
 */
export async function selectWinningTicket(
  seed: string,
  itemId: string,
  ticketsSold: number,
): Promise<number> {
  if (!Number.isInteger(ticketsSold) || ticketsSold < 1) {
    throw new Error("ticketsSold must be a positive integer");
  }
  const n = BigInt(ticketsSold);
  const limit = (1n << 64n) - ((1n << 64n) % n);
  for (let counter = 0; ; counter++) {
    const digest = new Uint8Array(
      await crypto.subtle.digest(
        "SHA-256",
        encoder.encode(`${seed}:${itemId}:${ticketsSold}:${counter}`),
      ),
    );
    for (let offset = 0; offset + 8 <= digest.length; offset += 8) {
      let chunk = 0n;
      for (let i = 0; i < 8; i++) chunk = (chunk << 8n) | BigInt(digest[offset + i] ?? 0);
      if (chunk < limit) return Number(chunk % n) + 1;
    }
  }
}

/** Inclusive [first, last] runs of an ascending list of ticket numbers. */
export type TicketRanges = [number, number][];

export function toTicketRanges(sorted: number[]): TicketRanges {
  const ranges: TicketRanges = [];
  for (const n of sorted) {
    const last = ranges.at(-1);
    if (last && n === last[1] + 1) last[1] = n;
    else ranges.push([n, n]);
  }
  return ranges;
}

/** The ticket number at 1-based position `index` of the sold tickets. */
export function ticketAt(ranges: TicketRanges, index: number): number | null {
  let left = index;
  for (const [first, last] of ranges) {
    const size = last - first + 1;
    if (left <= size) return first + left - 1;
    left -= size;
  }
  return null;
}

export interface DrawTranscript {
  // v1 (past draws) used the selected position as the ticket number. v2 maps it
  // onto the sold numbers, which lucky picks can leave with gaps.
  algorithm: "sha256-commit-reveal-rejection-v1" | "sha256-commit-reveal-sold-index-v2";
  soldRanges?: TicketRanges; // v2 only
  itemId: string;
  seedHash: string | null; // commitment published at creation; null only for legacy items
  seed: string;
  ticketsSold: number;
  winningTicketNumber: number;
}

export async function verifyDrawTranscript(t: DrawTranscript): Promise<boolean> {
  if (t.seedHash !== null && (await sha256Hex(t.seed)) !== t.seedHash) return false;
  const index = await selectWinningTicket(t.seed, t.itemId, t.ticketsSold);
  if (t.algorithm === "sha256-commit-reveal-rejection-v1") return index === t.winningTicketNumber;
  return ticketAt(t.soldRanges ?? [], index) === t.winningTicketNumber;
}
