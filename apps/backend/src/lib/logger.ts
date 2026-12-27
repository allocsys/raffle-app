// Item 15 (observability): one shared structured logger for the whole backend.
//
// Every line is a single JSON object: { ts, level, msg, requestId?, ...fields }.
// Rules enforced here so call sites cannot leak by accident:
//  - fields whose key looks like a secret or PII (token/secret/password/
//    authorization/cookie/initData/email/phone/document/...) are dropped;
//  - string values are truncated and long opaque tokens / URL query strings
//    are scrubbed;
//  - logged paths go through redactPath() (ids -> ":id"), see lib/logging.ts.
// LOG_LEVEL=debug|info|warn|error|silent (default info; silent under
// NODE_ENV=test unless LOG_LEVEL is set explicitly).
//
// Error tracking hook: reportError() always emits a structured error line
// (that is what an alert rule on Render/log drain keys off: level=error, or
// msg=http_5xx / unhandled_error). If ERROR_WEBHOOK_URL is set it ALSO POSTs
// the same scrubbed payload there (fire-and-forget, 3s timeout) — point it at
// any collector (Sentry tunnel, Better Stack, a Telegram-alert relay, ...).
// No external service is required and no secret is needed beyond the URL
// itself, which must be treated as a secret if it embeds a token. Alerting
// readiness: 5xx rate (msg=http_5xx/unhandled_error), outbox age/failed and
// readiness come from GET /readyz detail (auth-gated, cached; health.ts).

export type LogLevel = "debug" | "info" | "warn" | "error";
export type LogFields = Record<string, unknown>;

const LEVEL_ORDER: Record<LogLevel | "silent", number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 50,
};

function minLevel(): number {
  const raw = process.env.LOG_LEVEL?.toLowerCase();
  if (raw && raw in LEVEL_ORDER) return LEVEL_ORDER[raw as LogLevel | "silent"];
  if (process.env.NODE_ENV === "test") return LEVEL_ORDER.silent;
  return LEVEL_ORDER.info;
}

const SENSITIVE_KEY =
  /(token|secret|password|passwd|authorization|cookie|init_?data|api_?key|email|phone|full_?name|document|receipt|destination|iban|card)/i;

/** Scrub one string: drop URL query strings, mask long opaque tokens, cap length. */
export function scrubString(value: string): string {
  let out = value.replace(/([?&][^=\s&]+)=[^\s&]*/g, "$1=<redacted>");
  out = out.replace(/\b[A-Za-z0-9_-]{32,}\b/g, "<redacted>");
  out = out.replace(/\b\d{7,}:[A-Za-z0-9_-]{20,}\b/g, "<redacted>"); // bot-token shape
  out = out.replace(/\brfa_[A-Za-z0-9_-]+/g, "<redacted>"); // agent-token shape
  return out.length > 500 ? `${out.slice(0, 500)}…` : out;
}

export function scrubFields(fields: LogFields | undefined): LogFields {
  if (!fields) return {};
  const out: LogFields = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined || SENSITIVE_KEY.test(key)) continue;
    if (value instanceof Error) {
      out[key] = { name: value.name, message: scrubString(value.message) };
    } else if (typeof value === "string") {
      out[key] = scrubString(value);
    } else if (typeof value === "number" || typeof value === "boolean" || value === null) {
      out[key] = value;
    } else if (Array.isArray(value)) {
      out[key] = value.slice(0, 20).map((v) => (typeof v === "string" ? scrubString(v) : v));
    } else if (typeof value === "object") {
      out[key] = scrubFields(value as LogFields);
    }
    // functions/bigints/symbols are dropped rather than crashing JSON.stringify
  }
  return out;
}

const UUID_SEGMENT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NUMERIC_SEGMENT = /^\d+$/;
const OPAQUE_SEGMENT = /^[A-Za-z0-9_-]{20,}$/;

/**
 * Redact identifiers from a URL path before logging (item 15: no PII in
 * paths). UUIDs, numeric ids (Telegram user ids) and long opaque segments
 * (referral codes, tokens) become ":id"; static route segments stay readable.
 * Query strings are never included.
 */
export function redactPath(path: string): string {
  const clean = path.split("?")[0] ?? "/";
  return clean
    .split("/")
    .map((segment) =>
      UUID_SEGMENT.test(segment) || NUMERIC_SEGMENT.test(segment) || OPAQUE_SEGMENT.test(segment)
        ? ":id"
        : segment,
    )
    .join("/");
}

function emit(level: LogLevel, msg: string, fields?: LogFields): void {
  if (LEVEL_ORDER[level] < minLevel()) return;
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    level,
    msg,
    ...scrubFields(fields),
  });
  // The logger IS the console sink (item 15); everywhere else no-console.
  // eslint-disable-next-line no-console
  if (level === "error" || level === "warn") console.error(line);
  // eslint-disable-next-line no-console
  else console.log(line);
}

export interface Logger {
  debug(msg: string, fields?: LogFields): void;
  info(msg: string, fields?: LogFields): void;
  warn(msg: string, fields?: LogFields): void;
  error(msg: string, fields?: LogFields): void;
  child(bindings: LogFields): Logger;
}

function makeLogger(bindings: LogFields): Logger {
  return {
    debug: (msg, fields) => emit("debug", msg, { ...bindings, ...fields }),
    info: (msg, fields) => emit("info", msg, { ...bindings, ...fields }),
    warn: (msg, fields) => emit("warn", msg, { ...bindings, ...fields }),
    error: (msg, fields) => emit("error", msg, { ...bindings, ...fields }),
    child: (extra) => makeLogger({ ...bindings, ...extra }),
  };
}

export const logger: Logger = makeLogger({});

// --- Error tracking hook -----------------------------------------------------

const inflightReports = new Set<Promise<void>>();

/** Test/shutdown helper: wait for fire-and-forget webhook deliveries. */
export async function flushErrorReports(): Promise<void> {
  await Promise.allSettled([...inflightReports]);
}

function validWebhookUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol === "https:") return raw;
    if (
      url.protocol === "http:" &&
      (url.hostname === "localhost" || url.hostname === "127.0.0.1")
    ) {
      return raw;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Structured error log + optional ERROR_WEBHOOK_URL delivery. Never throws,
 * never blocks the caller. `fields` are scrubbed exactly like log fields;
 * pass requestId/method/redacted path/status so alerts can correlate.
 */
export function reportError(
  err: unknown,
  fields: LogFields & { msg?: string } = {},
  env?: { ERROR_WEBHOOK_URL?: string },
): void {
  const { msg = "error", ...rest } = fields;
  const payload: LogFields = {
    ...rest,
    err:
      err instanceof Error
        ? { name: err.name, message: scrubString(err.message) }
        : { name: "NonError", message: scrubString(String(err)) },
  };
  emit("error", msg, payload);
  const url = validWebhookUrl(env?.ERROR_WEBHOOK_URL ?? process.env.ERROR_WEBHOOK_URL);
  if (!url) return;
  const delivery = (async () => {
    try {
      await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ts: new Date().toISOString(),
          level: "error",
          msg,
          ...scrubFields(payload),
        }),
        signal: AbortSignal.timeout(3_000),
      });
    } catch {
      // Alert delivery must never cascade into the request path; the
      // structured log line above is the durable record.
    }
  })();
  inflightReports.add(delivery);
  void delivery.finally(() => inflightReports.delete(delivery));
}
