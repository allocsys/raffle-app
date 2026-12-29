import { describe, expect, it, vi } from "vitest";
import { loadWithdrawableBalance } from "./withdrawable";

describe("loadWithdrawableBalance", () => {
  it("returns row value and excludes tier bonus types in query", async () => {
    let query = "";
    const sql = vi.fn(async (strings: TemplateStringsArray) => {
      query = strings.join("?");
      return [{ withdrawable: "3.50" }];
    }) as never;
    await expect(loadWithdrawableBalance(sql, "u1")).resolves.toBe("3.50");
    expect(query).toContain("referral_tier_bonus");
    expect(query).toContain("referral_tier_clawback");
  });
  it("defaults to zero", async () => {
    const sql = vi.fn(async () => []) as never;
    await expect(loadWithdrawableBalance(sql, 7)).resolves.toBe("0");
  });
});
