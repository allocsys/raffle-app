import { describe, expect, it } from "vitest";
import { selectWinningTicket, ticketAt, toTicketRanges, verifyDrawTranscript } from "./fairness";

describe("draw over gapped ticket numbers", () => {
  const numbers = [1, 2, 3, 40, 99, 100];
  it("maps every position onto a sold ticket", () => {
    const ranges = toTicketRanges(numbers);
    expect(numbers.map((_, i) => ticketAt(ranges, i + 1))).toEqual(numbers);
  });
  it("verifies a v2 transcript", async () => {
    const soldRanges = toTicketRanges(numbers);
    const index = await selectWinningTicket("seed", "item", numbers.length);
    const transcript = {
      algorithm: "sha256-commit-reveal-sold-index-v2" as const,
      itemId: "item",
      seedHash: null,
      seed: "seed",
      ticketsSold: numbers.length,
      soldRanges,
      winningTicketNumber: numbers[index - 1] as number,
    };
    await expect(verifyDrawTranscript(transcript)).resolves.toBe(true);
  });
});
