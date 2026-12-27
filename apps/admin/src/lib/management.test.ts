import { describe, expect, it } from "vitest";
import {
  broadcastRecipients,
  exportFilename,
  exportPath,
  normalizeAuditPage,
  normalizeUser,
  normalizeUsers,
  validateBalanceAdjustment,
  validateBroadcast,
} from "./management";
import { badgeLabel } from "@/components/AdminNav";
import { humanizeAction } from "@/screens/More";

describe("users normalizer", () => {
  it("maps canonical and alias shapes, banned via flag or status", () => {
    const users = normalizeUsers({
      users: [
        { id: 7, username: "sara", telegramId: 123, balanceUsd: 12.5, banned: true, banReason: "spam" },
        { userId: "u2", firstName: "Reza", lastName: "K", walletBalanceUsd: "3", status: "banned" },
        { username: "no-id" },
      ],
    });
    expect(users).toHaveLength(2);
    expect(users[0]).toMatchObject({ id: "7", displayName: "@sara", balanceUsd: 12.5, banned: true });
    expect(users[1]).toMatchObject({ displayName: "Reza K", balanceUsd: 3, banned: true });
  });

  it("tolerates bare arrays and missing balance", () => {
    expect(normalizeUsers([{ id: "1" }])[0].balanceUsd).toBeUndefined();
    expect(normalizeUser(null)).toBeNull();
  });
});

describe("balance adjustment validation", () => {
  it("computes the new balance for credit and deduction", () => {
    expect(validateBalanceAdjustment("10", "bonus", 5)).toEqual({
      ok: true,
      value: { amountUsd: 10, reason: "bonus", newBalanceUsd: 15 },
    });
    expect(validateBalanceAdjustment("-4.5", "correction", 5)).toMatchObject({
      ok: true,
      value: { newBalanceUsd: 0.5 },
    });
  });

  it("rejects zero, missing reason and below-zero results", () => {
    expect(validateBalanceAdjustment("0", "x", 5).ok).toBe(false);
    expect(validateBalanceAdjustment("5", "  ", 5).ok).toBe(false);
    expect(validateBalanceAdjustment("-6", "x", 5).ok).toBe(false);
    expect(validateBalanceAdjustment("abc", "x", 5).ok).toBe(false);
  });
});

describe("audit normalizer", () => {
  it("reads entries + cursor and alias fields", () => {
    const page = normalizeAuditPage({
      entries: [
        { id: "a1", action: "user.banned", actor: "joe", targetType: "user", targetId: 7, createdAt: "2026-12-27T00:00:00Z" },
        { type: "broadcast.sent", metadata: { recipients: 42 } },
      ],
      nextCursor: "c2",
    });
    expect(page.nextCursor).toBe("c2");
    expect(page.entries[0]).toMatchObject({ action: "user.banned", actor: "joe", target: "user 7" });
    expect(page.entries[1].detail).toContain("recipients: 42");
    expect(normalizeAuditPage({}).nextCursor).toBeNull();
  });

  it("humanizes action names", () => {
    expect(humanizeAction("user.balance_adjusted")).toBe("User balance adjusted");
  });
});

describe("broadcast + export helpers", () => {
  it("validates broadcast copy", () => {
    expect(validateBroadcast(" Hi ", " Body ")).toEqual({ ok: true, value: { title: "Hi", body: "Body" } });
    expect(validateBroadcast("", "x").ok).toBe(false);
    expect(validateBroadcast("x", "").ok).toBe(false);
  });

  it("reads recipient counts defensively", () => {
    expect(broadcastRecipients({ recipients: 12 })).toBe(12);
    expect(broadcastRecipients({ broadcast: { sentCount: 3 } })).toBe(3);
    expect(broadcastRecipients({ ok: true })).toBeNull();
  });

  it("builds export paths and dated filenames", () => {
    expect(exportPath("topups")).toBe("/api/admin/export/topups.csv");
    expect(exportFilename("users", new Date("2026-12-27T10:00:00Z"))).toBe("raffle-users-2026-12-27.csv");
  });
});

describe("nav badge", () => {
  it("hides at zero and caps at 99+", () => {
    expect(badgeLabel(0)).toBeNull();
    expect(badgeLabel(7)).toBe("7");
    expect(badgeLabel(150)).toBe("99+");
  });
});
