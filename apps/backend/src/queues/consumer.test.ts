import { describe, expect, it } from "vitest";
import { decideDrawOutcome, hashSeedToInt } from "./consumer";

describe("decideDrawOutcome", () => {
  it("resolves a full sell-out as a normal completed draw, regardless of threshold", () => {
    // Sold-out always means tickets_sold === ticket_count >= reroll_threshold, but the function
    // shouldn't even need to compare -- status='sold_out' alone determines this.
    expect(
      decideDrawOutcome({ status: "sold_out", tickets_sold: 575, reroll_threshold: 500 }),
    ).toBe("complete");
  });

  it("rerolls a deadline-triggered item when tickets_sold meets the threshold exactly", () => {
    expect(
      decideDrawOutcome({ status: "drawing", tickets_sold: 500, reroll_threshold: 500 }),
    ).toBe("reroll");
  });

  it("rerolls a deadline-triggered item when tickets_sold exceeds the threshold", () => {
    expect(
      decideDrawOutcome({ status: "drawing", tickets_sold: 501, reroll_threshold: 500 }),
    ).toBe("reroll");
  });

  it("refunds a deadline-triggered item when tickets_sold is below the threshold", () => {
    // This is the direction that was previously inverted -- below threshold must be refund,
    // not reroll.
    expect(
      decideDrawOutcome({ status: "drawing", tickets_sold: 499, reroll_threshold: 500 }),
    ).toBe("refund");
  });

  it("returns null (no-op) for an item not in a resolvable state", () => {
    expect(decideDrawOutcome({ status: "open", tickets_sold: 10, reroll_threshold: 500 })).toBeNull();
    expect(
      decideDrawOutcome({ status: "completed", tickets_sold: 575, reroll_threshold: 500 }),
    ).toBeNull();
    expect(
      decideDrawOutcome({ status: "rerolled", tickets_sold: 500, reroll_threshold: 500 }),
    ).toBeNull();
    expect(
      decideDrawOutcome({ status: "refunded", tickets_sold: 10, reroll_threshold: 500 }),
    ).toBeNull();
  });
});

describe("hashSeedToInt", () => {
  it("is deterministic for the same seed", () => {
    const seed = "fixed-seed-value";
    expect(hashSeedToInt(seed)).toBe(hashSeedToInt(seed));
  });

  it("always returns a non-negative integer", () => {
    for (const seed of ["a", "b", "some-uuid-like-string", ""]) {
      const result = hashSeedToInt(seed);
      expect(Number.isInteger(result)).toBe(true);
      expect(result).toBeGreaterThanOrEqual(0);
    }
  });

  it("landing on a winning ticket number always falls within the sold pool (1..ticketsSold)", () => {
    // This is the property drawWinner actually relies on: 1 + (hash % ticketsSold) must stay in
    // range for any ticketsSold, including a small reroll pool.
    const ticketsSold = 17;
    for (const seed of ["seed-a", "seed-b", "seed-c", crypto.randomUUID()]) {
      const winningTicketNumber = 1 + (hashSeedToInt(seed) % ticketsSold);
      expect(winningTicketNumber).toBeGreaterThanOrEqual(1);
      expect(winningTicketNumber).toBeLessThanOrEqual(ticketsSold);
    }
  });
});
