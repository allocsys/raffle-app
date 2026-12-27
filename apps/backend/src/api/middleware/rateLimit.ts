// HTTP rate-limit middleware (item 6). One consistent 429 shape everywhere:
//   429 { error: "rate_limited", retryAfterSeconds, message }
//   Retry-After: <seconds>
// (Broadcast keeps its historical error code broadcast_rate_limited but now
// sends the same header/body fields; see adminControl.ts.)
import type { Context, MiddlewareHandler } from "hono";
import { getConnInfo } from "@hono/node-server/conninfo";
import type { Env } from "@/lib/env";
import { createDbClient } from "@/lib/db/client";
import {
  checkPersistedRateLimit,
  proxyTrustFromEnv,
  resolveClientIp,
  type RateLimitDecision,
  type RateLimiter,
} from "@/lib/auth/rateLimit";

/** Trusted-proxy client IP for this request (socket peer as fallback). */
export function clientIp(c: Context<{ Bindings: Env }>): string {
  let remoteAddress: string | null = null;
  try {
    remoteAddress = getConnInfo(c).remote.address ?? null;
  } catch {
    // Not running under @hono/node-server (tests calling app.fetch): no
    // socket peer available; header rules still apply, else "unknown".
    remoteAddress = null;
  }
  return resolveClientIp({
    headers: c.req.raw.headers,
    remoteAddress,
    trust: proxyTrustFromEnv(c.env),
  });
}

export function rateLimitedResponse(
  c: Context<{ Bindings: Env }>,
  retryAfterSeconds: number,
  error = "rate_limited",
): Response {
  const seconds = Math.max(1, Math.ceil(retryAfterSeconds));
  c.header("Retry-After", String(seconds));
  return c.json(
    {
      error,
      retryAfterSeconds: seconds,
      message: `Too many requests. Retry after ${seconds} seconds.`,
    },
    429,
  );
}

export interface RateLimitOptions {
  scope: string;
  /** In-process limiter (mutually exclusive with `persisted`). */
  limiter?: RateLimiter;
  /** Persisted DB limiter budget (login/setup/session surfaces). */
  persisted?: { maxHits: number; windowMs: number };
  /**
   * Key shape: "ip" (public surfaces), "userIp" (authed writes — needs
   * requireAuth to have run first), or a custom key extractor.
   */
  key?: "ip" | "userIp" | ((c: Context<{ Bindings: Env }>) => string);
}

export function rateLimit(options: RateLimitOptions): MiddlewareHandler<{ Bindings: Env }> {
  return async (c, next) => {
    const ip = clientIp(c);
    let key: string;
    if (typeof options.key === "function") {
      key = options.key(c);
    } else if (options.key === "userIp") {
      const user = (c.var as { telegramUser?: { id: number | string } }).telegramUser;
      key = `${options.scope}:${user?.id ?? "anon"}:${ip}`;
    } else {
      key = `${options.scope}:${ip}`;
    }

    let decision: RateLimitDecision;
    if (options.persisted) {
      decision = await checkPersistedRateLimit(createDbClient(c.env), {
        scope: options.scope,
        key,
        maxHits: options.persisted.maxHits,
        windowMs: options.persisted.windowMs,
      });
    } else if (options.limiter) {
      decision = options.limiter.check(key);
    } else {
      throw new Error(`rateLimit(${options.scope}): limiter or persisted budget required`);
    }
    if (!decision.allowed) return rateLimitedResponse(c, decision.retryAfterSeconds);
    await next();
  };
}
