import { describe, expect, it } from "vitest";
import {
  OUTBOX_PRIORITY,
  backoffSeconds,
  dedupeKeyForMessage,
  priorityForMessage,
  truncateError,
} from "./outbox";

describe("dedupeKeyForMessage", () => {
  it("derives stable keys per job type", () => {
    expect(dedupeKeyForMessage({ type: "execute_draw", itemId: "item-1" })).toBe(
      "execute_draw:item-1",
    );
    expect(dedupeKeyForMessage({ type: "send_notification", notificationId: "n-1" })).toBe(
      "send_notification:n-1",
    );
  });

  it("stars poll keys carry the generation so the chain cannot self-conflict", () => {
    expect(dedupeKeyForMessage({ type: "poll_payment_confirmation", topupRequestId: "t-1" })).toBe(
      "poll_stars_topup:t-1:0",
    );
    expect(
      dedupeKeyForMessage({
        type: "poll_payment_confirmation",
        topupRequestId: "t-1",
        pollAttempt: 3,
      }),
    ).toBe("poll_stars_topup:t-1:3");
  });
});

describe("priorityForMessage (draw > poll > transactional > broadcast/watchlist)", () => {
  it("orders the lanes", () => {
    const draw = priorityForMessage({ type: "execute_draw", itemId: "i" });
    const poll = priorityForMessage({ type: "poll_payment_confirmation", topupRequestId: "t" });
    const transactional = priorityForMessage(
      { type: "send_notification", notificationId: "n" },
      "draw_won",
    );
    const broadcast = priorityForMessage(
      { type: "send_notification", notificationId: "n" },
      "announcement",
    );
    const watchlist = priorityForMessage(
      { type: "send_notification", notificationId: "n" },
      "watchlist_ending_soon",
    );
    expect(draw).toBe(OUTBOX_PRIORITY.executeDraw);
    expect(draw).toBeLessThan(poll);
    expect(poll).toBeLessThan(transactional);
    expect(transactional).toBeLessThan(broadcast);
    expect(watchlist).toBe(broadcast);
  });

  it("unknown notification type defaults to transactional lane", () => {
    expect(priorityForMessage({ type: "send_notification", notificationId: "n" })).toBe(
      OUTBOX_PRIORITY.transactional,
    );
  });
});

describe("backoffSeconds (30s doubling, 15min cap, equal jitter)", () => {
  it("doubles the base per attempt", () => {
    const max = () => 1;
    expect(backoffSeconds(1, max)).toBe(30);
    expect(backoffSeconds(2, max)).toBe(60);
    expect(backoffSeconds(3, max)).toBe(120);
    expect(backoffSeconds(4, max)).toBe(240);
    expect(backoffSeconds(5, max)).toBe(480);
  });

  it("caps at 15 minutes", () => {
    expect(backoffSeconds(6, () => 1)).toBe(900);
    expect(backoffSeconds(20, () => 1)).toBe(900);
    expect(backoffSeconds(100, () => 1)).toBe(900);
  });

  it("jitter spreads within [base/2, base]", () => {
    expect(backoffSeconds(1, () => 0)).toBe(15);
    expect(backoffSeconds(1, () => 0.5)).toBe(23);
    for (let attempt = 1; attempt <= 10; attempt++) {
      const base = Math.min(900, 30 * 2 ** (attempt - 1));
      const value = backoffSeconds(attempt, Math.random);
      expect(value).toBeGreaterThanOrEqual(base / 2);
      expect(value).toBeLessThanOrEqual(base);
    }
  });
});

describe("truncateError", () => {
  it("truncates and redacts bot tokens", () => {
    expect(truncateError(new Error("x".repeat(600)))).toHaveLength(500);
    expect(
      truncateError(
        new Error("fetch https://api.telegram.org/bot123456:AAE-secret_token/sendMessage failed"),
      ),
    ).toBe("fetch https://api.telegram.org/bot<redacted>/sendMessage failed");
    expect(truncateError("plain")).toBe("plain");
  });
});
