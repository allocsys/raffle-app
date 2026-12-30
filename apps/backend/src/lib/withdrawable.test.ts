import { describe, expect, it } from "vitest";
import { lockedBonusCents } from "./withdrawable";

const e = (type: string, amount: number, ref: string | null = null) => ({
  type,
  amount_usd: String(amount),
  reference_id: ref,
});

describe("lockedBonusCents", () => {
  it("ignores spend made before the bonus", () => {
    expect(lockedBonusCents([e("ticket_purchase", -50, "a"), e("referral_bonus", 5)])).toBe(500);
  });
  it("unlocks with later spend and relocks on refund", () => {
    const spent = [e("referral_bonus", 5), e("ticket_purchase", -3, "a")];
    expect(lockedBonusCents(spent)).toBe(200);
    expect(lockedBonusCents([...spent, e("refund", 3, "a")])).toBe(500);
  });
  it("does not lock a refund of spend that unlocked nothing", () => {
    expect(lockedBonusCents([e("ticket_purchase", -3, "a"), e("refund", 3, "a")])).toBe(0);
  });
});
