import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "@/lib/appEnv";
import { logger, redactPath, reportError } from "@/lib/logger";

// Item 15: requestId + structured request log for EVERY request, errors
// included. The id is echoed as X-Request-Id and embedded in every error
// envelope (lib/errors.ts). A client-supplied X-Request-Id is honoured only
// if it is short and safe-charset (log-injection guard); otherwise a UUID
// is minted. Paths are redacted (ids -> ":id"); query strings, headers,
// bodies and Telegram ids are never logged. 5xx responses additionally go
// through reportError() (structured error line + optional
// ERROR_WEBHOOK_URL) unless onError already reported that exact failure.
// LOG_REQUESTS=0 disables the per-request info line (5xx reporting stays).
const SAFE_REQUEST_ID = /^[A-Za-z0-9._-]{8,128}$/;

export function requestLogger(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const incoming = c.req.header("X-Request-Id");
    const requestId = incoming && SAFE_REQUEST_ID.test(incoming) ? incoming : crypto.randomUUID();
    c.set("requestId", requestId);
    c.header("X-Request-Id", requestId);
    const started = Date.now();
    await next();
    const status = c.res.status;
    const fields = {
      requestId,
      method: c.req.method,
      path: redactPath(c.req.path),
      status,
      durationMs: Date.now() - started,
    };
    if (status >= 500 && !c.var.errorReported) {
      reportError(new Error(`http_${status}`), { msg: "http_5xx", ...fields }, c.env);
    } else if (process.env.LOG_REQUESTS !== "0") {
      if (status >= 500) logger.error("request", fields);
      else logger.info("request", fields);
    }
  };
}

export { redactPath } from "@/lib/logger";
