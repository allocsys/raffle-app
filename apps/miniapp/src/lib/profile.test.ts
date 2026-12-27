import { describe, expect, it } from "vitest";
import {
  balanceSnapshot,
  memberSinceMs,
  normalizeNotificationPrefs,
  referralSummary,
  sponsorChipStatus,
  telegramIdentity,
} from "@/lib/profile";
import type { Sponsor } from "@/lib/sponsor";

describe("telegramIdentity", () => {
  it("uses photo, name and handle when present", () => {
    const id = telegramIdentity(
      { first_name: "Joe", last_name: "Avery", username: "joe", photo_url: "https://t.me/i.jpg" },
      "Guest",
    );
    expect(id).toEqual({
      displayName: "Joe Avery",
      handle: "@joe",
      initial: "J",
      photoUrl: "https://t.me/i.jpg",
    });
  });
  it("falls back to guest + initial, rejects non-https photo", () => {
    expect(telegramIdentity(null, "Guest")).toEqual({
      displayName: "Guest",
      handle: null,
      initial: "G",
      photoUrl: null,
    });
    expect(telegramIdentity({ first_name: "Sara", photo_url: "http://x/y.jpg" }, "Guest").photoUrl).toBeNull();
  });
});

describe("sponsorChipStatus", () => {
  const sponsor = (status: Sponsor["status"]): Sponsor => ({ status });
  it("maps every sponsor state", () => {
    expect(sponsorChipStatus(null, "loading")).toBe("loading");
    expect(sponsorChipStatus(null, "ready")).toBe("none");
    expect(sponsorChipStatus(null, "error")).toBe("unknown");
    expect(sponsorChipStatus(sponsor("pending"), "ready")).toBe("pending");
    expect(sponsorChipStatus(sponsor("approved"), "ready")).toBe("verified");
    expect(sponsorChipStatus(sponsor("rejected"), "ready")).toBe("rejected");
    expect(sponsorChipStatus(sponsor("banned"), "ready")).toBe("banned");
    expect(sponsorChipStatus(sponsor("unknown"), "ready")).toBe("unknown");
  });
});

describe("balanceSnapshot", () => {
  it("reads balance and counts pending transactions", () => {
    expect(
      balanceSnapshot({
        balanceUsd: 12.5,
        transactions: [{ status: "pending" }, { status: "completed" }, { status: "processing" }],
      }),
    ).toEqual({ balanceUsd: 12.5, pendingCount: 2 });
  });
  it("returns null on junk", () => {
    expect(balanceSnapshot(null)).toBeNull();
    expect(balanceSnapshot({})).toBeNull();
  });
});

describe("referralSummary / memberSinceMs / prefs", () => {
  it("reads referral fields and aliases", () => {
    expect(referralSummary({ referredCount: 3, earnedUsd: 1.25 })).toEqual({ invited: 3, earnedUsd: 1.25 });
    expect(referralSummary({})).toBeNull();
  });
  it("parses member-since aliases, hides when absent", () => {
    expect(memberSinceMs({ user: { createdAt: "2026-01-02T00:00:00Z" } })).toBe(Date.parse("2026-01-02T00:00:00Z"));
    expect(memberSinceMs({ user: { joined_at: 1767225600 } })).toBe(1767225600000);
    expect(memberSinceMs({ user: { id: 1 } })).toBeNull();
  });
  it("normalizes notification prefs with defaults", () => {
    expect(normalizeNotificationPrefs({ preferences: { marketing: true } })).toEqual({
      drawResults: true,
      walletActivity: true,
      marketing: true,
    });
    expect(normalizeNotificationPrefs(null).marketing).toBe(false);
  });
});
