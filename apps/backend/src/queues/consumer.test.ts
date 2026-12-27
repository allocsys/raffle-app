import { describe, expect, it } from "vitest";
import { decideDrawOutcome } from "./consumer";
import { deriveTicketCount, requiredTicketCount } from "@/lib/economics";

// reroll_threshold is a required TICKET COUNT (migration 0009), derived from admin
// creation values: value $999, margin 15%, ticket price $1 -> 1149 tickets total,
// 999 required. The old percent bug stored 87 and rerolled after 87 tickets.
describe("admin-creation values -> draw outcome (audit P0-1 regression)", () => {
  const ticketCount = deriveTicketCount(999, 15, 1);
  const threshold = requiredTicketCount(999, 1);
  it("derives canonical counts", () => {
    expect(ticketCount).toBe(1149);
    expect(threshold).toBe(999);
  });
  it("87 tickets at deadline refunds (old bug rerolled here)", () => {
    expect(
      decideDrawOutcome({ status: "drawing", tickets_sold: 87, reroll_threshold: threshold }),
    ).toBe("refund");
  });
  it("999 tickets at deadline rerolls", () => {
    expect(
      decideDrawOutcome({ status: "drawing", tickets_sold: 999, reroll_threshold: threshold }),
    ).toBe("reroll");
  });
  it("small item can reroll: value $10, price $1 -> threshold 10, not 87", () => {
    const t = requiredTicketCount(10, 1);
    expect(t).toBe(10);
    expect(decideDrawOutcome({ status: "drawing", tickets_sold: 10, reroll_threshold: t })).toBe(
      "reroll",
    );
  });
  it("ticket price divides: value $999 at $5 -> 230 total, 200 required", () => {
    expect(deriveTicketCount(999, 15, 5)).toBe(230);
    expect(requiredTicketCount(999, 5)).toBe(200);
  });
});

describe("decideDrawOutcome", () => {
  it("sold_out always completes", () => {
    expect(
      decideDrawOutcome({ status: "sold_out", tickets_sold: 575, reroll_threshold: 500 }),
    ).toBe("complete");
  });
  it("below threshold refunds, at/above rerolls", () => {
    expect(decideDrawOutcome({ status: "drawing", tickets_sold: 499, reroll_threshold: 500 })).toBe(
      "refund",
    );
    expect(decideDrawOutcome({ status: "drawing", tickets_sold: 500, reroll_threshold: 500 })).toBe(
      "reroll",
    );
  });
  it("non-resolvable states are no-ops", () => {
    for (const status of ["open", "completed", "rerolled", "refunded"] as const) {
      expect(decideDrawOutcome({ status, tickets_sold: 10, reroll_threshold: 5 })).toBeNull();
    }
  });
});
