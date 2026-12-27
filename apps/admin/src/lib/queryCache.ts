// Zero-dependency keyed cache + in-flight dedupe (best-practices item 18).
// React Query was rejected: ~40kB gzip for three screens' worth of reads and
// lockfile churn; this covers dedupe/TTL/invalidation in ~100 lines.
//
// Money-safety: callers opt INTO a TTL per endpoint. The plan's NEVER-cache
// list (balance/ledger, queues, notifications, watchlist, auth, draw outcome)
// gets dedupe-only (concurrent identical GETs share one request) and no TTL.
// Any mutation invalidates the whole cache (see api.ts), so a cached read can
// never survive a write it should reflect.

interface Entry<T> {
  value: T;
  storedAt: number;
  ttlMs: number;
}

interface Inflight<T> {
  seq: number;
  promise: Promise<T>;
}

export class KeyedCache<T> {
  private entries = new Map<string, Entry<T>>();
  private inflight = new Map<string, Inflight<T>>();
  private seqs = new Map<string, number>();

  constructor(private clone: (value: T) => T = (v) => v) {}

  /**
   * ttlMs <= 0 means dedupe-only: concurrent calls share one fetch, nothing
   * is retained afterwards. force starts a new fetch even if one is in
   * flight / cached; the superseded fetch can no longer store its result
   * (out-of-order overwrite guard) and its callers receive the newer result.
   */
  getOrFetch(
    key: string,
    ttlMs: number,
    fetcher: () => Promise<T>,
    options: { force?: boolean; cacheable?: (value: T) => boolean } = {},
  ): Promise<T> {
    if (!options.force) {
      const hit = this.entries.get(key);
      if (hit && Date.now() - hit.storedAt < hit.ttlMs) {
        return Promise.resolve(this.clone(hit.value));
      }
      const pending = this.inflight.get(key);
      if (pending) return pending.promise.then((v) => this.clone(v));
    }

    const seq = (this.seqs.get(key) ?? 0) + 1;
    this.seqs.set(key, seq);
    const promise = (async () => {
      const value = await fetcher();
      if (this.seqs.get(key) !== seq) {
        // Superseded (forced refetch or invalidation) while in flight: never
        // store, and hand callers the newer result when there is one.
        const newer = this.inflight.get(key);
        if (newer && newer.seq !== seq) return newer.promise;
        const hit = this.entries.get(key);
        if (hit) return hit.value;
        return value;
      }
      if (ttlMs > 0 && (options.cacheable?.(value) ?? true)) {
        this.entries.set(key, { value, storedAt: Date.now(), ttlMs });
      }
      return value;
    })();
    this.inflight.set(key, { seq, promise });
    // Clear only our own inflight slot; failures are never cached.
    void promise
      .catch(() => undefined)
      .finally(() => {
        if (this.inflight.get(key)?.seq === seq) this.inflight.delete(key);
      });
    return promise.then((v) => this.clone(v));
  }

  /** Drop cached values (all, or one key prefix) and orphan in-flight fetches. */
  invalidate(prefix?: string): void {
    for (const key of [...this.entries.keys()]) {
      if (!prefix || key.startsWith(prefix)) this.entries.delete(key);
    }
    for (const key of [...this.inflight.keys()]) {
      if (!prefix || key.startsWith(prefix)) {
        // Bump seq so the orphaned fetch cannot store on completion; its
        // existing callers still receive its (pre-invalidation) result.
        this.seqs.set(key, (this.seqs.get(key) ?? 0) + 1);
        this.inflight.delete(key);
      }
    }
  }
}

/** fetch with an AbortController timeout; external signal still honoured. */
export async function fetchWithTimeout(
  input: string,
  init: RequestInit,
  timeoutMs: number,
  externalSignal?: AbortSignal,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("request_timeout")), timeoutMs);
  const onExternalAbort = () => controller.abort(externalSignal?.reason);
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort(externalSignal.reason);
    else externalSignal.addEventListener("abort", onExternalAbort, { once: true });
  }
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener("abort", onExternalAbort);
  }
}
