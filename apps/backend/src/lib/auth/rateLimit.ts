// Best-effort in-Worker rate limiting for admin login/setup. State is per-isolate memory:
// it slows credential stuffing from one source but is NOT a distributed guarantee (each
// Cloudflare isolate has its own map). Documented as such in README; put a real WAF/rate
// rule in front for production.

export class RateLimiter {
  private hits = new Map<string, number[]>();
  constructor(
    private maxHits: number,
    private windowMs: number,
  ) {}

  /** Returns true if allowed (and records the hit), false if the limit is exceeded. */
  allow(key: string, now: number = Date.now()): boolean {
    const cutoff = now - this.windowMs;
    const recent = (this.hits.get(key) ?? []).filter((t) => t > cutoff);
    if (recent.length >= this.maxHits) {
      this.hits.set(key, recent);
      return false;
    }
    recent.push(now);
    this.hits.set(key, recent);
    if (this.hits.size > 10_000) this.hits.clear(); // crude memory bound
    return true;
  }
}

export const loginLimiter = new RateLimiter(10, 15 * 60 * 1000);
export const setupLimiter = new RateLimiter(5, 60 * 60 * 1000);

export function clientKey(headers: Headers, scope: string): string {
  const ip = headers.get("cf-connecting-ip") ?? headers.get("x-forwarded-for") ?? "unknown";
  return `${scope}:${ip}`;
}
