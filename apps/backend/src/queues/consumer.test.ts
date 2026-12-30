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

import { notificationText } from "@/lib/i18n";
import { dedupeKeyForMessage, OUTBOX_PRIORITY, priorityForMessage } from "@/lib/outbox";

describe("E3 draw push templates EN/FA", () => {
  it("draw_starting localized at creation, no winner named", () => {
    const text = notificationText("draw_starting", { title: "Phone" });
    expect(text.en.title).toBe("Draw starting");
    expect(text.en.body).toContain('"Phone"');
    expect(text.en.body).not.toMatch(/winning|winner/i);
    expect(text.fa.title).toContain("قرعه‌کشی");
    expect(text.fa.body).toContain("Phone");
  });
  it("watcher refund copy does not claim tickets", () => {
    const text = notificationText("draw_refunded_watcher", { title: "Phone" });
    expect(text.en.body).toContain("ticket buyers were refunded");
    expect(text.en.body).not.toContain("your");
    expect(text.fa.body).toContain("Phone");
  });
});

describe("E3 outbox lanes + dedupe", () => {
  const send = { type: "send_notification", notificationId: "42" } as const;
  it("draw pushes ride the draw lane, ahead of transactional/broadcast", () => {
    for (const type of ["draw_starting", "draw_completed", "draw_rerolled", "draw_refunded"]) {
      expect(priorityForMessage(send, type)).toBe(OUTBOX_PRIORITY.draw);
    }
    expect(OUTBOX_PRIORITY.draw).toBeLessThan(OUTBOX_PRIORITY.transactional);
    expect(priorityForMessage(send, "watchlist_ending_soon")).toBe(OUTBOX_PRIORITY.broadcast);
    expect(priorityForMessage(send, "topup_confirmed")).toBe(OUTBOX_PRIORITY.transactional);
  });
  it("delivery dedupe key is per notification", () => {
    expect(dedupeKeyForMessage(send)).toBe("send_notification:42");
  });
});
