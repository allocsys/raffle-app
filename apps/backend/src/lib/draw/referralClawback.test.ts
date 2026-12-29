import { describe, expect, it, vi } from "vitest";
import { clawbackReferralTierBonuses } from "./referralClawback";

function fakeTx(bonuses: unknown[], balance: string, inserted: unknown[]) {
  const calls: string[] = [];
  const tx = vi.fn(async (strings: TemplateStringsArray) => {
    const q = strings.join("?");
    calls.push(q);
    if (q.includes("referral_tier_bonus")) return bonuses;
    if (q.includes("sum(amount_usd)")) return [{ balance }];
    if (q.includes("insert into wallet_transactions")) return inserted;
    return [];
  }) as never as Parameters<typeof clawbackReferralTierBonuses>[0] & {
    json: (v: unknown) => unknown;
  };
  (tx as { json: (v: unknown) => unknown }).json = (v) => v;
  return { tx, calls };
}

describe("clawbackReferralTierBonuses", () => {
  it("claws back unspent bonus once", async () => {
    const { tx } = fakeTx(
      [{ user_id: "u1", amount_usd: "1.00", metadata: { purchaseId: "p1" } }],
      "5.00",
      [{ id: "x" }],
    );
    const r = await clawbackReferralTierBonuses(tx, "item1");
    expect(r.clawedBackUsd).toBe(1);
    expect(r.count).toBe(1);
  });
  it("skips spent bonus and missing purchase id", async () => {
    const { tx } = fakeTx(
      [
        { user_id: "u1", amount_usd: "1.00", metadata: { purchaseId: "p1" } },
        { user_id: "u2", amount_usd: "1.00", metadata: {} },
      ],
      "0.00",
      [],
    );
    const r = await clawbackReferralTierBonuses(tx, "item1");
    expect(r.clawedBackUsd).toBe(0);
  });
  it("replay insert conflict counts zero", async () => {
    const { tx } = fakeTx(
      [{ user_id: "u1", amount_usd: "0.50", metadata: { purchaseId: "p1" } }],
      "2.00",
      [],
    );
    const r = await clawbackReferralTierBonuses(tx, "item1");
    expect(r.clawedBackUsd).toBe(0);
  });
});
