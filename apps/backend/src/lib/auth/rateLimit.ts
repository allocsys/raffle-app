// Rate limiting (best-practices item 6).
//
// Two layers, chosen per surface:
//  - Persisted (rate_limit_hits table, migration 0015) where surviving a
//    restart/redeploy matters and the request rate is low: admin login,
//    admin setup, Telegram session exchange. A redeploy must not reset a
//    credential-stuffing budget.
//  - In-process sliding window for the higher-volume surfaces (wallet
//    writes, ticket buys, public config, readiness): one Render instance
//    means process memory IS the whole app; a restart resetting these is
//    acceptable (authed writes are additionally bounded by per-user row
//    locks + persisted daily limits, and broadcast keeps its own persisted
//    limit in lib/broadcast.ts).
//
// Client IP (trusted-proxy): the deploy is a direct Render web service
// (render.yaml, *.onrender.com — no Cloudflare in front), so the socket
// peer is Render's edge and the real client is the entry Render appended
// to X-Forwarded-For. TRUSTED_PROXY_HOPS (default 1) says how many trusted
// hops append to that header; we take the entry that many from the RIGHT
// and never the spoofable leftmost/first entry (a client can prepend
// anything). Set 0 when running direct/local (socket address only), 2 if
// another trusted proxy (e.g. Cloudflare) is put in front of Render.
// cf-connecting-ip is honoured only with TRUST_CLOUDFLARE_IP=1 — without
// Cloudflare in front that header is pure client input.
//
// Every limiter is bounded: at maxKeys the oldest/expired keys are evicted
// one by one — never a clear()-all, which would hand every attacker a
// fresh budget the moment the map filled.
import { createHash } from "node:crypto";
import type postgres from "postgres";

export interface RateLimitDecision {
  allowed: boolean;
  /** Seconds until the oldest in-window hit expires (>=1 when blocked). */
  retryAfterSeconds: number;
  /** Hits left in the current window after this decision. */
  remaining: number;
}

const DEFAULT_MAX_KEYS = 10_000;

export class RateLimiter {
  private hits = new Map<string, number[]>();
  constructor(
    private maxHits: number,
    private windowMs: number,
    private maxKeys: number = DEFAULT_MAX_KEYS,
  ) {}

  /** Record a hit if within budget; report the decision either way. */
  check(key: string, now: number = Date.now()): RateLimitDecision {
    const cutoff = now - this.windowMs;
    const recent = (this.hits.get(key) ?? []).filter((t) => t > cutoff);
    // Refresh insertion order so eviction drops the least-recently-active.
    this.hits.delete(key);
    if (recent.length >= this.maxHits) {
      this.hits.set(key, recent);
      const oldest = recent[0] ?? now;
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000)),
        remaining: 0,
      };
    }
    recent.push(now);
    this.hits.set(key, recent);
    this.evict(now);
    return { allowed: true, retryAfterSeconds: 0, remaining: this.maxHits - recent.length };
  }

  /** Returns true if allowed (and records the hit), false if exceeded. */
  allow(key: string, now: number = Date.now()): boolean {
    return this.check(key, now).allowed;
  }

  get size(): number {
    return this.hits.size;
  }

  // Bounded memory without clear()-all: first drop keys whose hits have all
  // expired, then evict least-recently-active keys until back under the cap.
  private evict(now: number): void {
    if (this.hits.size <= this.maxKeys) return;
    const cutoff = now - this.windowMs;
    for (const [key, times] of this.hits) {
      if (this.hits.size <= this.maxKeys) return;
      if (times.every((t) => t <= cutoff)) this.hits.delete(key);
    }
    for (const key of this.hits.keys()) {
      if (this.hits.size <= this.maxKeys) return;
      this.hits.delete(key);
    }
  }
}

// ---- Client IP resolution -------------------------------------------------

export interface ProxyTrustConfig {
  /** Trusted hops appending to X-Forwarded-For (default 1 = Render edge). */
  trustedProxyHops: number;
  /** Honour cf-connecting-ip (only when Cloudflare really is in front). */
  trustCloudflareIp: boolean;
}

export function proxyTrustFromEnv(env: {
  TRUSTED_PROXY_HOPS?: string;
  TRUST_CLOUDFLARE_IP?: string;
}): ProxyTrustConfig {
  const raw = env.TRUSTED_PROXY_HOPS;
  const parsed = raw === undefined || raw.trim() === "" ? 1 : Number(raw);
  const hops = Number.isInteger(parsed) ? Math.min(10, Math.max(0, parsed)) : 1;
  const cf = (env.TRUST_CLOUDFLARE_IP ?? "").trim().toLowerCase();
  return { trustedProxyHops: hops, trustCloudflareIp: cf === "1" || cf === "true" };
}

// Loose IP shape check (v4 dotted / v6 colon-hex): enough to reject garbage
// and header-injection attempts before a value becomes a limiter key.
function isIpLike(value: string): boolean {
  if (value.length === 0 || value.length > 45) return false;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(value)) {
    return value.split(".").every((part) => Number(part) <= 255);
  }
  return /^[0-9a-fA-F:]+$/.test(value) && value.includes(":");
}

/**
 * Resolve the rate-limit client IP. `remoteAddress` is the socket peer
 * (Hono getConnInfo); it is the fallback whenever no trusted header applies.
 * Never returns the first X-Forwarded-For entry unless it is also the entry
 * the trusted hops vouch for.
 */
export function resolveClientIp(input: {
  headers: Headers;
  remoteAddress?: string | null;
  trust: ProxyTrustConfig;
}): string {
  const { headers, trust } = input;
  const remote =
    input.remoteAddress && isIpLike(input.remoteAddress.trim()) ? input.remoteAddress.trim() : null;

  if (trust.trustCloudflareIp) {
    const cf = headers.get("cf-connecting-ip")?.trim();
    if (cf && isIpLike(cf)) return cf;
  }
  if (trust.trustedProxyHops > 0) {
    const xff = headers.get("x-forwarded-for");
    if (xff) {
      const entries = xff
        .split(",")
        .map((e) => e.trim())
        .filter((e) => e.length > 0);
      // The rightmost entry was appended by the nearest trusted hop and is
      // the peer IT saw; each additional trusted hop moves one entry left.
      // A chain shorter than the trusted-hop count vouches for nothing.
      const idx = entries.length - trust.trustedProxyHops;
      const candidate = idx >= 0 ? entries[idx] : undefined;
      if (candidate && isIpLike(candidate)) return candidate;
    }
  }
  return remote ?? "unknown";
}

/** Limiter key for an IP-scoped surface. Kept for existing callers/tests. */
export function clientKey(headers: Headers, scope: string, ip?: string): string {
  return `${scope}:${ip ?? resolveClientIp({ headers, trust: proxyTrustFromEnv({}) })}`;
}

// ---- Limiters -------------------------------------------------------------
// Budgets are deliberately above normal Beta/human use; they exist to bound
// abuse and runaway clients, not to throttle real users (shared-NAT IPs and
// miniapp polling/retries included).

/** Admin login: persisted (below), 10 / 15 min / IP. */
export const LOGIN_LIMIT = { maxHits: 10, windowMs: 15 * 60 * 1000 } as const;
/** First-admin setup: persisted, 5 / hour / IP. */
export const SETUP_LIMIT = { maxHits: 5, windowMs: 60 * 60 * 1000 } as const;
/** Database backup (re-checks the password): persisted, 5 / hour / IP. */
export const BACKUP_LIMIT = { maxHits: 5, windowMs: 60 * 60 * 1000 } as const;
/** Session exchange: persisted per IP (pre-validation) … */
export const SESSION_IP_LIMIT = { maxHits: 60, windowMs: 5 * 60 * 1000 } as const;
/** … plus in-process per user+IP after initData validates. */
export const sessionUserLimiter = new RateLimiter(20, 5 * 60 * 1000);
/** GET /api/auth/me (authed read): generous per user+IP. */
export const authMeLimiter = new RateLimiter(120, 60 * 1000);
/** GET /admin/auth/status (public): per IP. */
export const adminStatusLimiter = new RateLimiter(60, 60 * 1000);
/** Wallet writes (topup/withdrawal/stars quote): per user+IP. */
export const walletWriteLimiter = new RateLimiter(60, 60 * 1000);
/** Ticket buys: per user+IP (idempotency + balance checks still apply). */
export const ticketBuyLimiter = new RateLimiter(60, 60 * 1000);
/** Public payment-config: per IP (response is also TTL/HTTP cached). */
export const publicConfigLimiter = new RateLimiter(120, 60 * 1000);
/** /readyz + /api/health: generous per IP (external pingers welcome). */
export const readinessLimiter = new RateLimiter(300, 60 * 1000);
/** Sponsor apply (Raffle Hub): per user+IP, manual-review queue protection. */
export const sponsorApplyLimiter = new RateLimiter(10, 60 * 60 * 1000);
/** Campaign create/edit/escrow writes (Raffle Hub): per user+IP. */
export const campaignWriteLimiter = new RateLimiter(60, 60 * 1000);

// Back-compat names (pre-item-6 in-process admin limiters). Login/setup now
// go through the persisted limiter; these remain for any other caller.
export const loginLimiter = new RateLimiter(LOGIN_LIMIT.maxHits, LOGIN_LIMIT.windowMs);
export const setupLimiter = new RateLimiter(SETUP_LIMIT.maxHits, SETUP_LIMIT.windowMs);

// ---- Persisted limiter ----------------------------------------------------

type Sql = postgres.Sql;

/** Hash limiter keys at rest: raw IPs/user ids are not stored in the table. */
export function rateLimitKeyHash(scope: string, key: string): string {
  return createHash("sha256").update(`${scope}\n${key}`).digest("hex");
}

/**
 * DB-backed sliding window (rate_limit_hits, migration 0015). Serialised
 * per (scope,key) with a transaction advisory lock so concurrent attempts
 * cannot both slip under the cap; expired hits for the key are pruned in
 * the same transaction, keeping the table proportional to live windows.
 * Throws on DB failure — callers fail closed via the route error path
 * (login/setup/session all need the DB immediately afterwards anyway).
 */
export async function checkPersistedRateLimit(
  sql: Sql,
  input: { scope: string; key: string; maxHits: number; windowMs: number },
): Promise<RateLimitDecision> {
  const keyHash = rateLimitKeyHash(input.scope, input.key);
  const windowSeconds = input.windowMs / 1000;
  return sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext(${input.scope}), hashtext(${keyHash}))`;
    await tx`
      delete from rate_limit_hits
      where scope = ${input.scope} and key_hash = ${keyHash}
        and hit_at <= now() - make_interval(secs => ${windowSeconds})
    `;
    const rows = await tx<{ hit_at: Date }[]>`
      select hit_at from rate_limit_hits
      where scope = ${input.scope} and key_hash = ${keyHash}
      order by hit_at asc
    `;
    if (rows.length >= input.maxHits) {
      const oldest = rows[0] ? new Date(rows[0].hit_at).getTime() : Date.now();
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((oldest + input.windowMs - Date.now()) / 1000)),
        remaining: 0,
      };
    }
    await tx`
      insert into rate_limit_hits (scope, key_hash) values (${input.scope}, ${keyHash})
    `;
    return {
      allowed: true,
      retryAfterSeconds: 0,
      remaining: input.maxHits - rows.length - 1,
    };
  });
}
