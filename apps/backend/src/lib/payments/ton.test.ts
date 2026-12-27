import { beforeEach, describe, expect, it } from "vitest";
import {
  fetchIncomingTransfers,
  fetchTonUsdRate,
  resetTonRateCache,
  tonDeeplink,
} from "@/lib/payments/ton";

function rates(gecko: number | null, tonapi: number | null): typeof fetch {
  return (async (url: string) => {
    const isGecko = url.includes("coingecko");
    const rate = isGecko ? gecko : tonapi;
    if (rate === null) return new Response("down", { status: 502 });
    return Response.json(
      isGecko
        ? { "the-open-network": { usd: rate } }
        : { rates: { TON: { prices: { USD: rate } } } },
    );
  }) as typeof fetch;
}

describe("TON helpers", () => {
  beforeEach(resetTonRateCache);

  it("uses either source and rejects disagreement", async () => {
    expect(await fetchTonUsdRate(rates(0.72, 0.721))).toBe(0.72);
    resetTonRateCache();
    expect(await fetchTonUsdRate(rates(null, 0.721))).toBe(0.721);
    resetTonRateCache();
    expect(await fetchTonUsdRate(rates(0.72, 1.5))).toBeNull();
    expect(await fetchTonUsdRate(rates(null, null))).toBeNull();
  });

  it("keeps only plain incoming transfers with a comment", async () => {
    const tx = (hash: string, message: string, out: unknown[] = []) => ({
      utime: 100,
      transaction_id: { lt: "1", hash },
      in_msg: { source: "EQsender", value: "2000000000", message },
      out_msgs: out,
    });
    const source = (async () =>
      Response.json({
        ok: true,
        result: [tx("a", "r-abc\n"), tx("bounced", "r-def", [{}]), tx("nocomment", "")],
      })) as unknown as typeof fetch;
    expect(await fetchIncomingTransfers("EQx", 0, undefined, source)).toEqual([
      { hash: "a", utime: 100, nano: 2_000_000_000, comment: "r-abc" },
    ]);
  });

  it("builds a wallet link", () => {
    expect(tonDeeplink("EQx", 5, "r-1")).toBe(
      "https://app.tonkeeper.com/transfer/EQx?amount=5&text=r-1",
    );
  });
});
