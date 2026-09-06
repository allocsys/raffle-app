import { describe, expect, it } from "vitest";
import { topupTxType } from "./confirmation";

// applyTopupConfirmation itself needs a real Postgres transaction (sql.begin) and isn't unit
// tested here, matching the existing convention in queues/consumer.test.ts -- only the pure
// decision logic (decideDrawOutcome, hashSeedToInt there; topupTxType here) is covered, not the
// DB-dependent functions that use it.
describe("topupTxType", () => {
  it("collapses usdt and bnb into the coarser topup_crypto ledger type", () => {
    expect(topupTxType("usdt")).toBe("topup_crypto");
    expect(topupTxType("bnb")).toBe("topup_crypto");
  });

  it("maps stars to topup_stars", () => {
    expect(topupTxType("stars")).toBe("topup_stars");
  });

  it("maps irr to topup_irr", () => {
    expect(topupTxType("irr")).toBe("topup_irr");
  });
});
