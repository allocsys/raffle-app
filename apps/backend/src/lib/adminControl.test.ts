import { describe, expect, it } from "vitest";
import {
  adjustmentIdempotencyKey,
  applyAdjustment,
  broadcastRateLimit,
  csvCell,
  csvMoney,
  decideEnd,
  decidePause,
  decideResume,
  isBanned,
  parseAdjustBalance,
  parseBan,
  parseBroadcast,
  parseExportKind,
  toCsv,
  BROADCAST_MAX_PER_HOUR,
  BROADCAST_MIN_INTERVAL_MS,
} from "@/lib/adminControl";
import {
  notificationCategory,
  shouldDeliver,
  DEFAULT_NOTIFICATION_PREFERENCES,
} from "@/lib/notificationPrefs";

describe("parseAdjustBalance", () => {
  it("accepts signed cent amounts with a reason", () => {
    expect(parseAdjustBalance({ amountUsd: 25.5, reason: " goodwill " })).toEqual({
      ok: true,
      value: { amountUsd: 25.5, reason: "goodwill" },
    });
    expect(parseAdjustBalance({ amountUsd: -0.01, reason: "clawback" }).ok).toBe(true);
    expect(parseAdjustBalance({ amountUsd: 100_000, reason: "max" }).ok).toBe(true);
  });
  it("rejects zero, sub-cent, oversized, and non-number amounts", () => {
    for (const amountUsd of [0, 1.005, 100_000.01, -100_001, "5", Number.NaN, null, undefined]) {
      expect(parseAdjustBalance({ amountUsd, reason: "x" })).toEqual({
        ok: false,
        error: "invalid_amount",
      });
    }
  });
  it("requires a bounded reason", () => {
    for (const reason of [undefined, "", "   ", 42, "x".repeat(501)]) {
      expect(parseAdjustBalance({ amountUsd: 5, reason })).toEqual({
        ok: false,
        error: "invalid_reason",
      });
    }
    expect(parseAdjustBalance({ amountUsd: 5, reason: "x".repeat(500) }).ok).toBe(true);
  });
});

describe("applyAdjustment (debit floor)", () => {
  it("credits and debits in exact cents", () => {
    expect(applyAdjustment(10, 2.5)).toEqual({ ok: true, balanceUsd: 12.5 });
    expect(applyAdjustment(10, -10)).toEqual({ ok: true, balanceUsd: 0 });
    expect(applyAdjustment(0.1, 0.2)).toEqual({ ok: true, balanceUsd: 0.3 });
  });
  it("refuses a debit below zero", () => {
    expect(applyAdjustment(10, -10.01)).toEqual({ ok: false, error: "insufficient_balance" });
    expect(applyAdjustment(0, -0.01)).toEqual({ ok: false, error: "insufficient_balance" });
  });
  it("namespaces the ledger idempotency key", () => {
    expect(adjustmentIdempotencyKey("abc-123")).toBe("admin_adjustment:abc-123");
  });
});

describe("parseBan / isBanned", () => {
  it("accepts ban with/without reason and unban", () => {
    expect(parseBan({ banned: true, reason: " fraud " })).toEqual({
      ok: true,
      value: { banned: true, reason: "fraud" },
    });
    expect(parseBan({ banned: true })).toEqual({ ok: true, value: { banned: true, reason: null } });
    expect(parseBan({ banned: false })).toEqual({
      ok: true,
      value: { banned: false, reason: null },
    });
  });
  it("rejects non-boolean banned and oversized reason", () => {
    expect(parseBan({ banned: "yes" })).toEqual({ ok: false, error: "invalid_banned" });
    expect(parseBan({})).toEqual({ ok: false, error: "invalid_banned" });
    expect(parseBan({ banned: true, reason: "x".repeat(501) })).toEqual({
      ok: false,
      error: "invalid_reason",
    });
  });
  it("isBanned keys off banned_at only", () => {
    expect(isBanned({ banned_at: new Date() })).toBe(true);
    expect(isBanned({ banned_at: null })).toBe(false);
    expect(isBanned(null)).toBe(false);
    expect(isBanned(undefined)).toBe(false);
  });
});

describe("item pause/resume/end decisions (idempotent)", () => {
  it("pause: open unpaused pauses, repeat is a noop, non-open conflicts", () => {
    expect(decidePause({ status: "open", is_paused: false })).toEqual({ action: "pause" });
    expect(decidePause({ status: "open", is_paused: true })).toEqual({ action: "noop" });
    expect(decidePause({ status: "drawing", is_paused: false }).action).toBe("conflict");
    expect(decidePause({ status: "completed", is_paused: false }).action).toBe("conflict");
  });
  it("resume: paused open resumes, repeat/terminal noop, drawing conflicts", () => {
    expect(decideResume({ status: "open", is_paused: true })).toEqual({ action: "resume" });
    expect(decideResume({ status: "open", is_paused: false })).toEqual({ action: "noop" });
    expect(decideResume({ status: "refunded", is_paused: true })).toEqual({ action: "noop" });
    expect(decideResume({ status: "sold_out", is_paused: true }).action).toBe("conflict");
  });
  it("end: open ends, drawing/sold_out already ending, terminal returns state", () => {
    expect(decideEnd({ status: "open" })).toEqual({ action: "end" });
    expect(decideEnd({ status: "drawing" })).toEqual({ action: "already_ending" });
    expect(decideEnd({ status: "sold_out" })).toEqual({ action: "already_ending" });
    for (const status of ["completed", "rerolled", "refunded"]) {
      expect(decideEnd({ status })).toEqual({ action: "terminal" });
    }
  });
});

describe("broadcast validation + rate limit", () => {
  it("caps title/body and requires both", () => {
    expect(parseBroadcast({ title: " Hi ", body: " Hello " })).toEqual({
      ok: true,
      value: { title: "Hi", body: "Hello" },
    });
    expect(parseBroadcast({ title: "", body: "x" })).toEqual({ ok: false, error: "invalid_title" });
    expect(parseBroadcast({ title: "x".repeat(101), body: "x" }).ok).toBe(false);
    expect(parseBroadcast({ title: "x", body: "" })).toEqual({ ok: false, error: "invalid_body" });
    expect(parseBroadcast({ title: "x", body: "x".repeat(2001) }).ok).toBe(false);
  });
  it("enforces the minimum interval with retry-after", () => {
    const now = 1_000_000_000;
    expect(broadcastRateLimit([], now)).toEqual({ allowed: true });
    expect(broadcastRateLimit([now - BROADCAST_MIN_INTERVAL_MS], now)).toEqual({ allowed: true });
    const limited = broadcastRateLimit([now - 60_000], now);
    expect(limited.allowed).toBe(false);
    if (!limited.allowed) expect(limited.retryAfterSeconds).toBe(240);
  });
  it("enforces the hourly cap even when the interval has passed", () => {
    const now = 1_000_000_000;
    const recent = Array.from(
      { length: BROADCAST_MAX_PER_HOUR },
      (_, i) => now - (i + 1) * 6 * 60_000,
    );
    const limited = broadcastRateLimit(recent, now);
    expect(limited.allowed).toBe(false);
    if (!limited.allowed) expect(limited.retryAfterSeconds).toBeGreaterThan(0);
    // Old broadcasts outside the window do not count.
    const old = Array.from({ length: BROADCAST_MAX_PER_HOUR }, () => now - 2 * 60 * 60_000);
    expect(broadcastRateLimit(old, now)).toEqual({ allowed: true });
  });
  it("announcements are marketing-category (muted by default, in-app still recorded)", () => {
    expect(notificationCategory("announcement")).toBe("marketing");
    expect(shouldDeliver("announcement", DEFAULT_NOTIFICATION_PREFERENCES)).toBe(false);
    expect(
      shouldDeliver("announcement", { ...DEFAULT_NOTIFICATION_PREFERENCES, marketing: true }),
    ).toBe(true);
    expect(notificationCategory("admin_adjustment")).toBe("walletActivity");
  });
});

describe("CSV export escaping", () => {
  it("quotes commas/quotes/newlines and doubles quotes", () => {
    expect(csvCell("plain")).toBe("plain");
    expect(csvCell("a,b")).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell("line1\nline2")).toBe('"line1\nline2"');
    expect(csvCell("a\rb")).toBe('"a\rb"');
  });
  it("neutralises spreadsheet formulas in string cells only", () => {
    expect(csvCell("=2+5")).toBe("'=2+5");
    expect(csvCell("+cmd")).toBe("'+cmd");
    expect(csvCell("-cmd")).toBe("'-cmd");
    expect(csvCell("@cmd")).toBe("'@cmd");
    expect(csvCell(-5)).toBe("-5"); // genuine numbers stay numeric
    expect(csvCell(0)).toBe("0");
  });
  it("renders null/boolean/date cells", () => {
    expect(csvCell(null)).toBe("");
    expect(csvCell(undefined)).toBe("");
    expect(csvCell(true)).toBe("true");
    expect(csvCell(new Date("2026-12-27T00:00:00Z"))).toBe("2026-12-27T00:00:00.000Z");
  });
  it("builds a CRLF document with a header row", () => {
    expect(
      toCsv(
        ["a", "b"],
        [
          [1, "x,y"],
          [2, null],
        ],
      ),
    ).toBe('a,b\r\n1,"x,y"\r\n2,\r\n');
    expect(toCsv(["a"], [])).toBe("a\r\n");
  });
  it("parses export kinds strictly", () => {
    expect(parseExportKind("users.csv")).toBe("users");
    expect(parseExportKind("tickets.csv")).toBe("tickets");
    expect(parseExportKind("kyc.csv")).toBeNull();
    expect(parseExportKind("users")).toBeNull();
    expect(parseExportKind("users.csv.exe")).toBeNull();
    expect(parseExportKind("../users.csv")).toBeNull();
  });
  it("formats money cells to 2dp", () => {
    expect(csvMoney("12.5")).toBe("12.50");
    expect(csvMoney(0)).toBe("0.00");
    expect(csvMoney(null)).toBe("");
    expect(csvMoney("junk")).toBe("");
  });
});
