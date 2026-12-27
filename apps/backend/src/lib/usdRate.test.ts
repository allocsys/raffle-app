import { describe, expect, it } from "vitest";
import { WALLEX_URL, resolveRate } from "@/lib/usdRate";

function sources(wallex: number | null, nerkhsanj: number | null): typeof fetch {
  return (async (url: string) => {
    const rate = url === WALLEX_URL ? wallex : nerkhsanj;
    if (rate === null) return new Response("down", { status: 502 });
    return Response.json(
      url === WALLEX_URL
        ? { result: { ask: [{ price: rate + 100 }], bid: [{ price: rate - 100 }] } }
        : { rates: { tether: rate } },
    );
  }) as typeof fetch;
}

describe("resolveRate", () => {
  it("prefers Wallex", async () => {
    expect(await resolveRate(290_000, sources(291_000, 292_000))).toEqual({
      rate: 291_000,
      source: "wallex",
    });
  });
  it("falls back to Nerkhsanj", async () => {
    expect(await resolveRate(290_000, sources(null, 292_000))).toEqual({
      rate: 292_000,
      source: "nerkhsanj",
    });
  });
  it("keeps the current rate when both are down", async () => {
    expect(await resolveRate(290_000, sources(null, null))).toBeNull();
  });
  it("rejects a jump from a single source", async () => {
    expect(await resolveRate(290_000, sources(500_000, 291_000))).toBeNull();
    expect(await resolveRate(290_000, sources(null, 500_000))).toBeNull();
  });
  it("accepts a jump both sources agree on", async () => {
    expect((await resolveRate(60_000, sources(290_000, 291_000)))?.rate).toBe(290_000);
  });
});
