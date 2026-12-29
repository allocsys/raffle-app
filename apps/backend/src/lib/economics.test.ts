import { describe, expect, it } from "vitest";
import {
  bundleDiscountBps,
  bundlePriceUsd,
  deriveTicketCount,
  referralClawbackUsd,
  referralSettingsFromRow,
  referralTierBonusUsd,
  referralTierFor,
  requiredTicketCount,
  roundUsd,
} from "./economics";

const s = {
  bronzeMinActiveBuyers: 1,
  silverMinActiveBuyers: 5,
  goldMinActiveBuyers: 20,
  bronzeBps: 200,
  silverBps: 300,
  goldBps: 500,
  bundle5DiscountBps: 500,
  bundle10DiscountBps: 1000,
};

describe("economics", () => {
  it("rounds and derives ticket counts", () => {
    expect(roundUsd(1.005)).toBe(1.01);
    expect(requiredTicketCount(100, 1)).toBe(100);
    expect(deriveTicketCount(100, 15, 1)).toBeGreaterThan(100);
  });
  it("tiers by active buyers", () => {
    expect(referralTierFor(0, s)).toEqual({ tier: "none", bps: 0 });
    expect(referralTierFor(1, s).tier).toBe("bronze");
    expect(referralTierFor(5, s).tier).toBe("silver");
    expect(referralTierFor(20, s)).toEqual({ tier: "gold", bps: 500 });
  });
  it("bonus floors to cents", () => {
    expect(referralTierBonusUsd(10, 200)).toBe(0.2);
    expect(referralTierBonusUsd(1, 200)).toBe(0.02);
    expect(referralTierBonusUsd(0.5, 200)).toBe(0.01);
  });
  it("bundle pricing", () => {
    expect(bundleDiscountBps(5, s)).toBe(500);
    expect(bundleDiscountBps(10, s)).toBe(1000);
    expect(bundleDiscountBps(3, s)).toBe(0);
    expect(bundlePriceUsd(1, 5, 500)).toBe(4.75);
    expect(bundlePriceUsd(1, 10, 1000)).toBe(9);
    expect(bundlePriceUsd(1, 10, 0)).toBe(10);
  });
  it("clawback unspent only", () => {
    expect(referralClawbackUsd(1, 5)).toBe(1);
    expect(referralClawbackUsd(1, 0.4)).toBe(0.4);
    expect(referralClawbackUsd(1, -2)).toBe(0);
  });
  it("settings from row", () => {
    const r = referralSettingsFromRow({ referral_tier_bronze_min: 1, bundle5_discount_bps: 500 });
    expect(r.bronzeMinActiveBuyers).toBe(1);
    expect(r.bundle5DiscountBps).toBe(500);
    expect(r.goldBps).toBe(0);
  });
});

describe("economics edges", () => {
  it("zero and negative inputs stay sane", () => {
    expect(referralTierBonusUsd(0, 500)).toBe(0);
    expect(bundlePriceUsd(2, 5, 0)).toBe(10);
    expect(referralClawbackUsd(0, 10)).toBe(0);
    expect(roundUsd(0)).toBe(0);
  });
});
