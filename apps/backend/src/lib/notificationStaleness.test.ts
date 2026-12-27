// Item 24: per-type delivery staleness TTLs + paused-item deadlines.
import { describe, expect, it } from "vitest";
import {
  isStaleNotification,
  isWatchlistAlertStale,
  notificationExpiresAt,
  notificationTtlMs,
} from "./notificationStaleness";
import { deadlineClaimable } from "@/queues/consumer";

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const now = new Date("2026-12-27T12:00:00Z");

describe("notification TTLs by type", () => {
  it("time-boxed alerts expire fast, broadcasts in a day", () => {
    expect(notificationTtlMs("watchlist_ending_soon")).toBe(1 * HOUR);
    expect(notificationTtlMs("watchlist_almost_full")).toBe(6 * HOUR);
    expect(notificationTtlMs("announcement")).toBe(1 * DAY);
    expect(notificationTtlMs("marketing_promo")).toBe(1 * DAY);
  });
  it("draw results keep a week; money/account notices 30 days", () => {
    for (const t of ["draw_won", "draw_completed", "draw_rerolled", "draw_refunded"]) {
      expect(notificationTtlMs(t), t).toBe(7 * DAY);
    }
    for (const t of [
      "topup_confirmed",
      "topup_rejected",
      "withdrawal_paid",
      "withdrawal_rejected",
      "kyc_approved",
      "kyc_rejected",
      "referral_bonus",
      "admin_adjustment",
      "account_suspended",
      "account_restored",
    ]) {
      expect(notificationTtlMs(t), t).toBe(30 * DAY);
    }
    expect(notificationTtlMs("something_new")).toBe(7 * DAY);
  });
  it("expires_at is enqueue time + TTL", () => {
    expect(notificationExpiresAt("announcement", now).getTime()).toBe(now.getTime() + DAY);
  });
});

describe("isStaleNotification", () => {
  it("ending-soon alert delivered after its hour is stale", () => {
    const created = new Date(now.getTime() - 2 * HOUR);
    expect(
      isStaleNotification(
        { type: "watchlist_ending_soon", createdAt: created, expiresAt: null },
        now,
      ),
    ).toBe(true);
    expect(
      isStaleNotification(
        {
          type: "watchlist_ending_soon",
          createdAt: new Date(now.getTime() - 30 * 60_000),
          expiresAt: null,
        },
        now,
      ),
    ).toBe(false);
  });
  it("stored expires_at wins over created_at + TTL (admin requeue extends)", () => {
    const created = new Date(now.getTime() - 40 * DAY);
    expect(
      isStaleNotification(
        { type: "announcement", createdAt: created, expiresAt: new Date(now.getTime() + HOUR) },
        now,
      ),
    ).toBe(false);
    expect(
      isStaleNotification(
        { type: "draw_won", createdAt: now, expiresAt: new Date(now.getTime() - 1) },
        now,
      ),
    ).toBe(true);
  });
  it("boundary: exactly at expiry is stale; draw result at 6 days is not", () => {
    expect(
      isStaleNotification(
        { type: "announcement", createdAt: new Date(now.getTime() - DAY), expiresAt: null },
        now,
      ),
    ).toBe(true);
    expect(
      isStaleNotification(
        { type: "draw_won", createdAt: new Date(now.getTime() - 6 * DAY), expiresAt: null },
        now,
      ),
    ).toBe(false);
  });
});

describe("watchlist alert live-state staleness", () => {
  const live = {
    status: "open",
    isPaused: false,
    endsAt: new Date(now.getTime() + 30 * 60_000),
    ticketsSold: 5,
    rerollThreshold: 10,
  };
  it("live open item: not stale", () => {
    expect(isWatchlistAlertStale("watchlist_ending_soon", live, now)).toBe(false);
  });
  it("ended / resolved / paused / deleted item: stale even inside TTL", () => {
    expect(
      isWatchlistAlertStale(
        "watchlist_ending_soon",
        { ...live, endsAt: new Date(now.getTime() - 1) },
        now,
      ),
    ).toBe(true);
    expect(
      isWatchlistAlertStale("watchlist_ending_soon", { ...live, status: "completed" }, now),
    ).toBe(true);
    expect(isWatchlistAlertStale("watchlist_ending_soon", { ...live, isPaused: true }, now)).toBe(
      true,
    );
    expect(isWatchlistAlertStale("watchlist_ending_soon", null, now)).toBe(true);
  });
  it("almost-full once threshold reached is stale; non-watchlist never", () => {
    expect(isWatchlistAlertStale("watchlist_almost_full", { ...live, ticketsSold: 10 }, now)).toBe(
      true,
    );
    expect(isWatchlistAlertStale("draw_won", null, now)).toBe(false);
  });
});

describe("paused-item deadline semantics", () => {
  // Pause halts sales/feed/alerts but NOT the deadline: a paused open
  // item past ends_at is claimed for draw/refund (deadlineClaimable has
  // no is_paused input by design).
  it("open item past deadline is claimable (paused or not)", () => {
    expect(
      deadlineClaimable(
        { status: "open", ends_at: new Date(now.getTime() - 1), starts_at: null },
        now,
      ),
    ).toBe(true);
  });
  it("future deadline / future start / non-open are not claimable", () => {
    expect(
      deadlineClaimable(
        { status: "open", ends_at: new Date(now.getTime() + HOUR), starts_at: null },
        now,
      ),
    ).toBe(false);
    expect(
      deadlineClaimable(
        {
          status: "open",
          ends_at: new Date(now.getTime() - 1),
          starts_at: new Date(now.getTime() + HOUR),
        },
        now,
      ),
    ).toBe(false);
    expect(
      deadlineClaimable(
        { status: "drawing", ends_at: new Date(now.getTime() - 1), starts_at: null },
        now,
      ),
    ).toBe(false);
  });
});
