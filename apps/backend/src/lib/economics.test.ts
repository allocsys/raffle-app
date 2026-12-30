import { describe, expect, it } from "vitest";
import {
  bundleDiscountBps,
  bundlePriceUsd,
  deriveTicketCount,
  referralClawbackUsd,
  bundleSettingsFromRow,
  requiredTicketCount,
  roundUsd,
} from "./economics";

const s = { bundle5DiscountBps: 500, bundle10DiscountBps: 1000 };

describe("economics", () => {
  it("rounds and derives ticket counts", () => {
    expect(roundUsd(1.005)).toBe(1.01);
    expect(requiredTicketCount(100, 1)).toBe(100);
    expect(deriveTicketCount(100, 15, 1)).toBeGreaterThan(100);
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
    expect(bundleSettingsFromRow({ bundle5_discount_bps: 500 })).toEqual({
      bundle5DiscountBps: 500,
      bundle10DiscountBps: 0,
    });
  });
});

describe("economics edges", () => {
  it("zero and negative inputs stay sane", () => {
    expect(bundlePriceUsd(2, 5, 0)).toBe(10);
    expect(referralClawbackUsd(0, 10)).toBe(0);
    expect(roundUsd(0)).toBe(0);
  });
});
