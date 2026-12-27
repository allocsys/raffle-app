import { describe, expect, it } from "vitest";
import { TtlCache } from "./ttlCache";
import { createCsvExportStream, csvHeaderLine, csvRowsChunk, toCsv } from "./adminControl";

describe("TtlCache (items 12/14)", () => {
  it("serves fresh values and reloads after expiry", async () => {
    let now = 1_000;
    const cache = new TtlCache({ now: () => now });
    let loads = 0;
    const load = async () => ++loads;
    expect(await cache.getOrLoad("k", 100, load)).toBe(1);
    now += 50;
    expect(await cache.getOrLoad("k", 100, load)).toBe(1);
    now += 100;
    expect(await cache.getOrLoad("k", 100, load)).toBe(2);
  });

  it("single-flights concurrent misses", async () => {
    const cache = new TtlCache();
    let loads = 0;
    const load = async () => {
      loads++;
      await new Promise((resolve) => setTimeout(resolve, 10));
      return loads;
    };
    const results = await Promise.all([
      cache.getOrLoad("k", 1_000, load),
      cache.getOrLoad("k", 1_000, load),
      cache.getOrLoad("k", 1_000, load),
    ]);
    expect(results).toEqual([1, 1, 1]);
    expect(loads).toBe(1);
  });

  it("never caches a loader rejection", async () => {
    const cache = new TtlCache();
    let attempts = 0;
    const load = async () => {
      attempts++;
      if (attempts === 1) throw new Error("db down");
      return attempts;
    };
    await expect(cache.getOrLoad("k", 1_000, load)).rejects.toThrow("db down");
    expect(await cache.getOrLoad("k", 1_000, load)).toBe(2);
  });

  it("invalidate by prefix and bounded size", async () => {
    const cache = new TtlCache({ maxEntries: 2 });
    cache.set("admin:stats", 1, 1_000);
    cache.set("admin:stats:timeseries:30", 2, 1_000);
    cache.set("referral:leaderboard:20:", 3, 1_000);
    expect(cache.size).toBe(2); // oldest evicted
    cache.invalidate("admin:stats");
    expect(cache.size).toBe(1);
    cache.invalidate();
    expect(cache.size).toBe(0);
  });
});

describe("streamed CSV export (item 12)", () => {
  async function readAll(stream: ReadableStream<Uint8Array>): Promise<string> {
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let out = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return out;
      out += decoder.decode(value, { stream: true });
    }
  }

  it("header/chunk helpers match toCsv byte-for-byte", () => {
    const rows = [
      [1, "x,y"],
      [2, null],
      ["=formula", 'say "hi"'],
    ];
    expect(csvHeaderLine(["a", "b"]) + csvRowsChunk(rows)).toBe(toCsv(["a", "b"], rows));
    expect(csvRowsChunk([])).toBe("");
  });

  it("streams pages in order and enforces the row cap exactly", async () => {
    const all = Array.from({ length: 25 }, (_, i) => [i]);
    const stream = createCsvExportStream({
      headers: ["n"],
      rowCap: 10,
      batchSize: 4,
      fetchPage: async (cursor, limit) => {
        const start = cursor ? Number(cursor) + 1 : 0;
        const rows = all.slice(start, start + limit);
        const last = rows[rows.length - 1];
        return { rows, lastKey: last ? String(last[0]) : null };
      },
    });
    const text = await readAll(stream);
    expect(text).toBe(toCsv(["n"], all.slice(0, 10)));
  });

  it("empty export is just the header; fetch failure errors the stream", async () => {
    const empty = createCsvExportStream({
      headers: ["n"],
      rowCap: 10,
      batchSize: 4,
      fetchPage: async () => ({ rows: [], lastKey: null }),
    });
    expect(await readAll(empty)).toBe("n\r\n");

    const failing = createCsvExportStream({
      headers: ["n"],
      rowCap: 10,
      batchSize: 4,
      fetchPage: async () => {
        throw new Error("db down");
      },
    });
    await expect(readAll(failing)).rejects.toThrow("db down");
  });
});
