import { describe, expect, it, vi } from "vitest";
import { attributeReferral } from "./attribution";

function fakeSql(rows: unknown[][]) {
  let i = 0;
  const tx = vi.fn(async () => rows[i++] ?? []);
  return { begin: async (fn: (t: unknown) => unknown) => fn(tx) } as never;
}

describe("attributeReferral", () => {
  it("invalid code", async () => {
    await expect(attributeReferral(fakeSql([]), 1, "!!")).resolves.toEqual({
      attributed: false,
      reason: "invalid_referral_code",
    });
  });
  it("referrer not found", async () => {
    const r = await attributeReferral(fakeSql([[]]), 1, "abc123");
    expect(r).toEqual({ attributed: false, reason: "referrer_not_found" });
  });
  it("user not found", async () => {
    const r = await attributeReferral(fakeSql([[{ telegram_id: "99" }], []]), 1, "abc123");
    expect(r).toEqual({ attributed: false, reason: "user_not_found" });
  });
  it("happy path legacy id", async () => {
    const r = await attributeReferral(
      fakeSql([
        [{ telegram_id: "12345" }],
        [{ referred_by: null, created_at: new Date() }],
        [{ count: "0" }],
        [{ referred_id: 1 }],
        [],
      ]),
      777,
      "ref_12345",
    );
    expect(r).toEqual({ attributed: true });
  });
  it("already attributed conflict", async () => {
    const r = await attributeReferral(
      fakeSql([
        [{ telegram_id: "12345" }],
        [{ referred_by: null, created_at: new Date() }],
        [{ count: "0" }],
        [],
      ]),
      777,
      "12345",
    );
    expect(r).toEqual({ attributed: false, reason: "already_attributed" });
  });
  it("self referral ineligible", async () => {
    const r = await attributeReferral(
      fakeSql([
        [{ telegram_id: "777" }],
        [{ referred_by: null, created_at: new Date() }],
        [{ count: "0" }],
      ]),
      777,
      "77777",
    );
    expect(r.attributed).toBe(false);
  });
});
