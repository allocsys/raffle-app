// Runtime configuration from process.env (Render dashboard / local shell).
// Secrets are set in Render, never committed.
//
// Item 21 (env validation at boot): validateEnv() is pure and unit-tested.
// Design constraint: NEVER brick the current Render deploy (render.yaml sets
// DATABASE_URL from the DB, MINIAPP_ORIGIN/ADMIN_ORIGIN/BOT_USERNAME as
// literals, and prompts for BOT_TOKEN/ADMIN_JWT_SECRET/
// TELEGRAM_WEBHOOK_SECRET). So boot FAILS only on truly unsafe config:
// missing DATABASE_URL/BOT_TOKEN/ADMIN_JWT_SECRET (any env, as before),
// a non-Postgres DATABASE_URL, or — in production — missing/invalid CORS
// origins (silently defaulting to localhost in prod would break the app
// invisibly; render.yaml sets both, so this cannot brick it). Everything
// else WARNS (structured log, no values): ADMIN_JWT_SECRET shorter than 32
// chars (plan target; the live secret's length is unknown and rotating it
// logs out admins, so warn-not-fail until waley confirms/rotates),
// malformed BOT_TOKEN/BOT_USERNAME, missing/short TELEGRAM_WEBHOOK_SECRET
// (webhook already fails closed and /readyz now fails readiness without
// it), non-integer DB_POOL_MAX/TRUSTED_PROXY_HOPS (existing parsers clamp/
// default), short INTERNAL_HEALTH_TOKEN, invalid ERROR_WEBHOOK_URL.
// PORT is validated by parsePort() in server.ts. The frontend API base
// (VITE_API_BASE_URL, no silent "" fallback) is a frontend concern — noted
// here only, backend scope cannot enforce it.
import { logger } from "@/lib/logger";

export interface Env {
  DATABASE_URL: string;
  MINIAPP_ORIGIN: string;
  ADMIN_ORIGIN: string;
  BOT_USERNAME?: string;
  BOT_TOKEN: string;
  ADMIN_JWT_SECRET: string;
  // When set, POST /admin/auth/setup (first admin) requires this value.
  ADMIN_SETUP_SECRET?: string;
  // "on" lets admins delete ended sold/sponsored listings. Never in production.
  ADMIN_PURGE_LISTINGS?: string;
  ADMIN_DB_CLEANUP?: string;
  // Telegram webhook secret_token. REQUIRED: webhook fails closed (503)
  // without it and /readyz reports not-ready (item 21).
  TELEGRAM_WEBHOOK_SECRET?: string;
  // Item 10: Postgres pool size (default 5, clamped 1..20; see lib/db/client.ts).
  DB_POOL_MAX?: string;
  // Item 6: trusted reverse-proxy hops in front of this process for
  // rate-limit client-IP resolution (default 1 = Render's edge; 0 = direct,
  // socket address only; see lib/auth/rateLimit.ts).
  TRUSTED_PROXY_HOPS?: string;
  // Item 6: set "1"/"true" ONLY when Cloudflare really is in front, to trust
  // cf-connecting-ip. Default off (direct Render deploy has no Cloudflare).
  TRUST_CLOUDFLARE_IP?: string;
  // Item 15: optional error-tracking webhook (structured 5xx payload POST).
  // Treat as a secret if the URL embeds a token. Unset = log-only alerting.
  ERROR_WEBHOOK_URL?: string;
  // Item 15: optional shared token for GET /readyz?detail=1 via the
  // X-Internal-Token header (admin JWT also works). Unset = admin-only.
  INTERNAL_HEALTH_TOKEN?: string;
  // Raffle Hub P4: set "off" to disable the live Bot API channel-admin
  // check on sponsor apply (tests do; production leaves unset = on).
  SPONSOR_VERIFICATION_API?: string;
  // TON top-ups are off unless the receiving address is set.
  TON_DEPOSIT_ADDRESS?: string;
  // Optional toncenter.com key for a higher rate limit.
  TONCENTER_API_KEY?: string;
}

export type DrawQueueMessage =
  | { type: "execute_draw"; itemId: string }
  | { type: "poll_payment_confirmation"; topupRequestId: string; pollAttempt?: number }
  | { type: "send_notification"; notificationId: string };

export type EnvSource = Record<string, string | undefined>;

export interface EnvValidation {
  env: Env;
  warnings: string[];
  production: boolean;
}

export function isProduction(source: EnvSource): boolean {
  return (
    source.NODE_ENV === "production" ||
    source.RENDER === "true" ||
    Boolean(source.RENDER_SERVICE_ID)
  );
}

const BOT_TOKEN_RE = /^\d{5,}:[A-Za-z0-9_-]{30,}$/;
const BOT_USERNAME_RE = /^[A-Za-z][A-Za-z0-9_]{4,31}$/;

function checkOrigin(
  name: "MINIAPP_ORIGIN" | "ADMIN_ORIGIN",
  raw: string | undefined,
  fallback: string,
  production: boolean,
  fatal: string[],
  warnings: string[],
): string {
  if (!raw) {
    if (production) fatal.push(`${name} is required in production`);
    return fallback;
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    (production ? fatal : warnings).push(`${name} is not a valid URL`);
    return fallback;
  }
  if (url.protocol !== "https:" && url.hostname !== "localhost" && url.hostname !== "127.0.0.1") {
    (production ? fatal : warnings).push(`${name} must be https in production`);
  }
  if (url.pathname !== "/" || url.search || url.hash) {
    warnings.push(`${name} should be a bare origin (scheme://host[:port])`);
  }
  return raw.replace(/\/$/, "");
}

export function validateEnv(source: EnvSource): EnvValidation {
  const production = isProduction(source);
  const fatal: string[] = [];
  const warnings: string[] = [];

  const required = ["DATABASE_URL", "BOT_TOKEN", "ADMIN_JWT_SECRET"] as const;
  const missing = required.filter((k) => !source[k]?.trim());
  if (missing.length > 0) fatal.push(`Missing required env vars: ${missing.join(", ")}`);

  if (source.DATABASE_URL && !/^postgres(ql)?:\/\//.test(source.DATABASE_URL)) {
    fatal.push("DATABASE_URL must be a postgres:// connection string");
  }
  if (source.BOT_TOKEN && !BOT_TOKEN_RE.test(source.BOT_TOKEN)) {
    warnings.push("BOT_TOKEN does not look like a Telegram bot token (<id>:<35 chars>)");
  }
  if (source.ADMIN_JWT_SECRET && source.ADMIN_JWT_SECRET.length < 32) {
    warnings.push("ADMIN_JWT_SECRET is shorter than 32 characters; rotate to a long random secret");
  }
  if (!source.TELEGRAM_WEBHOOK_SECRET) {
    warnings.push("TELEGRAM_WEBHOOK_SECRET is not set; webhook fails closed, /readyz not ready");
  } else if (source.TELEGRAM_WEBHOOK_SECRET.length < 16) {
    warnings.push("TELEGRAM_WEBHOOK_SECRET is shorter than 16 characters");
  }
  if (source.BOT_USERNAME && !BOT_USERNAME_RE.test(source.BOT_USERNAME.replace(/^@/, ""))) {
    warnings.push("BOT_USERNAME does not look like a Telegram username");
  }
  for (const key of ["DB_POOL_MAX", "TRUSTED_PROXY_HOPS"] as const) {
    const raw = source[key];
    if (raw !== undefined && raw.trim() !== "" && !/^\d+$/.test(raw.trim())) {
      warnings.push(`${key} is not a non-negative integer; the default will be used`);
    }
  }
  if (source.INTERNAL_HEALTH_TOKEN && source.INTERNAL_HEALTH_TOKEN.length < 16) {
    warnings.push("INTERNAL_HEALTH_TOKEN is shorter than 16 characters");
  }
  if (source.ERROR_WEBHOOK_URL) {
    try {
      const url = new URL(source.ERROR_WEBHOOK_URL);
      if (url.protocol !== "https:" && url.hostname !== "localhost") {
        warnings.push("ERROR_WEBHOOK_URL must be https; error webhook delivery disabled");
      }
    } catch {
      warnings.push("ERROR_WEBHOOK_URL is not a valid URL; error webhook delivery disabled");
    }
  }

  const miniappOrigin = checkOrigin(
    "MINIAPP_ORIGIN",
    source.MINIAPP_ORIGIN,
    "http://localhost:5173",
    production,
    fatal,
    warnings,
  );
  const adminOrigin = checkOrigin(
    "ADMIN_ORIGIN",
    source.ADMIN_ORIGIN,
    "http://localhost:5174",
    production,
    fatal,
    warnings,
  );

  if (fatal.length > 0) throw new Error(`Invalid environment: ${fatal.join("; ")}`);

  return {
    production,
    warnings,
    env: {
      DATABASE_URL: source.DATABASE_URL!,
      MINIAPP_ORIGIN: miniappOrigin,
      ADMIN_ORIGIN: adminOrigin,
      BOT_USERNAME: source.BOT_USERNAME,
      BOT_TOKEN: source.BOT_TOKEN!,
      ADMIN_JWT_SECRET: source.ADMIN_JWT_SECRET!,
      ADMIN_SETUP_SECRET: source.ADMIN_SETUP_SECRET,
      ADMIN_PURGE_LISTINGS: source.ADMIN_PURGE_LISTINGS,
      ADMIN_DB_CLEANUP: source.ADMIN_DB_CLEANUP,
      TELEGRAM_WEBHOOK_SECRET: source.TELEGRAM_WEBHOOK_SECRET,
      DB_POOL_MAX: source.DB_POOL_MAX,
      TRUSTED_PROXY_HOPS: source.TRUSTED_PROXY_HOPS,
      TRUST_CLOUDFLARE_IP: source.TRUST_CLOUDFLARE_IP,
      ERROR_WEBHOOK_URL: source.ERROR_WEBHOOK_URL,
      INTERNAL_HEALTH_TOKEN: source.INTERNAL_HEALTH_TOKEN,
      SPONSOR_VERIFICATION_API: source.SPONSOR_VERIFICATION_API,
      TON_DEPOSIT_ADDRESS: source.TON_DEPOSIT_ADDRESS?.trim() || undefined,
      TONCENTER_API_KEY: source.TONCENTER_API_KEY?.trim() || undefined,
    },
  };
}

/** Validate PORT (item 21): integer 1..65535, default 10000 (Render). */
export function parsePort(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") return 10000;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid PORT: must be an integer between 1 and 65535`);
  }
  return port;
}

export function envFromProcess(source: EnvSource = process.env): Env {
  const { env, warnings, production } = validateEnv(source);
  for (const warning of warnings) logger.warn("env_validation", { warning, production });
  return env;
}
