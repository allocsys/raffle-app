import { describe, expect, it, vi } from "vitest";
import { KeyedCache, fetchWithTimeout } from "./queryCache";

const deferred = <T,>() => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
};

describe("KeyedCache", () => {
  it("dedupes concurrent fetches for one key", async () => {
    const cache = new KeyedCache<number>();
    const fetcher = vi.fn(async () => 42);
    const [a, b] = await Promise.all([
      cache.getOrFetch("k", 0, fetcher),
      cache.getOrFetch("k", 0, fetcher),
    ]);
    expect([a, b]).toEqual([42, 42]);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("serves TTL hits without refetching, refetches after expiry", async () => {
    vi.useFakeTimers();
    try {
      const cache = new KeyedCache<number>();
      const fetcher = vi.fn(async () => fetcher.mock.calls.length);
      await cache.getOrFetch("k", 1000, fetcher);
      await cache.getOrFetch("k", 1000, fetcher);
      expect(fetcher).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(1001);
      await cache.getOrFetch("k", 1000, fetcher);
      expect(fetcher).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not cache when cacheable() is false or fetch fails", async () => {
    const cache = new KeyedCache<number>();
    const fetcher = vi.fn(async () => 1);
    await cache.getOrFetch("a", 1000, fetcher, { cacheable: () => false });
    await cache.getOrFetch("a", 1000, fetcher, { cacheable: () => false });
    expect(fetcher).toHaveBeenCalledTimes(2);
    const failing = vi.fn(async () => { throw new Error("boom"); });
    await expect(cache.getOrFetch("b", 1000, failing)).rejects.toThrow("boom");
    await expect(cache.getOrFetch("b", 1000, failing)).rejects.toThrow("boom");
    expect(failing).toHaveBeenCalledTimes(2);
  });

  it("forced refetch wins: slow older response cannot overwrite", async () => {
    const cache = new KeyedCache<string>();
    const slow = deferred<string>();
    const first = cache.getOrFetch("k", 60_000, () => slow.promise);
    const second = cache.getOrFetch("k", 60_000, async () => "new", { force: true });
    await expect(second).resolves.toBe("new");
    slow.resolve("old");
    await expect(first).resolves.toBe("new");
    // Cached value is the newer one.
    await expect(cache.getOrFetch("k", 60_000, async () => "other")).resolves.toBe("new");
  });

  it("invalidate orphans in-flight fetches so they cannot store", async () => {
    const cache = new KeyedCache<string>();
    const slow = deferred<string>();
    const first = cache.getOrFetch("k", 60_000, () => slow.promise);
    cache.invalidate();
    slow.resolve("stale");
    await expect(first).resolves.toBe("stale"); // existing caller still served
    const fetcher = vi.fn(async () => "fresh");
    await expect(cache.getOrFetch("k", 60_000, fetcher)).resolves.toBe("fresh");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

describe("fetchWithTimeout", () => {
  it("aborts after the timeout", async () => {
    vi.stubGlobal("fetch", (_input: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      }));
    await expect(fetchWithTimeout("/x", {}, 10)).rejects.toThrow("aborted");
    vi.unstubAllGlobals();
  });
});
