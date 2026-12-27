// Simple in-process TTL cache with single-flight loading (best-practices
// items 12/14). One instance per process; on Render that is the whole app,
// and a restart simply starts cold. Group C (item 14) may reuse this for
// rate/payment-config/categories/winners — keep the NEVER-cache list in
// plan.md in mind: balance/ledger, purchase/idempotency checks, top-up/
// withdrawal/KYC queues, notifications/unread, watchlist, auth/me, admin
// enabled check, draw outcome/seed, and the settings rate inside money
// transactions must never go through here.
//
// Semantics:
//  - getOrLoad returns the cached value while fresh; concurrent misses for
//    the same key share one loader call (single-flight), so a stats burst
//    after expiry runs the aggregate once, not once per request.
//  - A loader rejection is never cached; every waiter sees the rejection
//    and the next call retries.
//  - Entries are bounded (oldest evicted) so key cardinality (e.g. cursor
//    pages) cannot grow memory without limit.
//  - invalidate(prefix) drops matching keys (admin-write invalidation).

interface Entry<T> {
  value: T;
  expiresAt: number;
}

export interface TtlCacheOptions {
  maxEntries?: number;
  now?: () => number;
}

export class TtlCache {
  private readonly entries = new Map<string, Entry<unknown>>();
  private readonly inflight = new Map<string, Promise<unknown>>();
  private readonly maxEntries: number;
  private readonly now: () => number;

  constructor(options: TtlCacheOptions = {}) {
    this.maxEntries = Math.max(1, options.maxEntries ?? 256);
    this.now = options.now ?? Date.now;
  }

  async getOrLoad<T>(key: string, ttlMs: number, loader: () => Promise<T>): Promise<T> {
    const hit = this.entries.get(key);
    if (hit && hit.expiresAt > this.now()) return hit.value as T;
    if (hit) this.entries.delete(key);

    const pending = this.inflight.get(key);
    if (pending) return pending as Promise<T>;

    const promise = (async () => {
      const value = await loader();
      this.set(key, value, ttlMs);
      return value;
    })();
    this.inflight.set(key, promise);
    try {
      return await promise;
    } finally {
      if (this.inflight.get(key) === promise) this.inflight.delete(key);
    }
  }

  set<T>(key: string, value: T, ttlMs: number): void {
    this.entries.delete(key);
    this.entries.set(key, { value, expiresAt: this.now() + ttlMs });
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  /** Drop every key starting with `prefix` (or all keys when omitted). */
  invalidate(prefix?: string): void {
    if (prefix === undefined) {
      this.entries.clear();
      return;
    }
    for (const key of [...this.entries.keys()]) {
      if (key.startsWith(prefix)) this.entries.delete(key);
    }
  }

  get size(): number {
    return this.entries.size;
  }
}

/** Shared process-wide cache for admin stats / leaderboard (items 12/14). */
export const sharedTtlCache = new TtlCache();
