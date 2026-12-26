import { describe, expect, it } from "vitest";
import { topupTxType } from "./confirmation";

describe("topupTxType", () => {
  it("stars credits as topup_stars", () => {
    expect(topupTxType("stars")).toBe("topup_stars");
  });
  it("all manual rails credit honestly as topup_manual (no fake crypto/IRR types)", () => {
    expect(topupTxType("manual")).toBe("topup_manual");
    expect(topupTxType("usdt")).toBe("topup_manual");
    expect(topupTxType("bnb")).toBe("topup_manual");
    expect(topupTxType("irr")).toBe("topup_manual");
  });
});
