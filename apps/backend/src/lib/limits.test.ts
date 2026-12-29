import { describe, expect, it } from "vitest";
import { limitsResponse } from "./limits";

describe("limitsResponse", () => {
  it("remaining math", () => {
    const r = limitsResponse(
      { dailyDepositLimitUsd: 100, dailyTicketSpendLimitUsd: null },
      {
        depositUsedTodayUsd: 30,
        ticketSpendUsedTodayUsd: 5,
        dayStartUtc: "2026-12-30T00:00:00Z",
        resetsAt: "2026-12-31T00:00:00Z",
      },
    );
    expect(r.usage.depositRemainingTodayUsd).toBe(70);
    expect(r.limits.dailyDepositLimitUsd).toBe(100);
    expect(r.usage.resetsAt).toContain("2026-12-31");
  });
  it("over limit floors at zero or null", () => {
    const r = limitsResponse(
      { dailyDepositLimitUsd: 10, dailyTicketSpendLimitUsd: 10 },
      {
        depositUsedTodayUsd: 25,
        ticketSpendUsedTodayUsd: 10,
        dayStartUtc: "x",
        resetsAt: "y",
      },
    );
    expect(r.usage.depositRemainingTodayUsd ?? 0).toBe(0);
  });
});

describe("limitsResponse null limits", () => {
  it("unlimited stays null remaining", () => {
    const r = limitsResponse(
      { dailyDepositLimitUsd: null, dailyTicketSpendLimitUsd: null },
      { depositUsedTodayUsd: 0, ticketSpendUsedTodayUsd: 0, dayStartUtc: "x", resetsAt: "y" },
    );
    expect(r.usage.ticketSpendRemainingTodayUsd).toBeNull();
  });
});
