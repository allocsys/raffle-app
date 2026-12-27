// Pure admin-control logic (DB-free, unit-tested): balance-adjustment / ban /
// broadcast validation, item pause-resume-end state decisions, broadcast rate
// limiting, and CSV serialisation for admin exports.

import { roundUsd } from "@/lib/economics";

// ---------------------------------------------------------- balance adjustment

export const MAX_ADMIN_ADJUSTMENT_USD = 100_000;
export const MAX_ADJUSTMENT_REASON_LENGTH = 500;

export interface AdjustBalanceInput {
  amountUsd: number; // signed, whole cents, nonzero
  reason: string;
}

/**
 * POST /api/admin/users/:id/adjust-balance { amountUsd, reason }
 * amountUsd is signed (credit positive, debit negative), must be a finite
 * number with at most cent precision, nonzero, |amount| <= $100,000.
 * reason is required (trimmed, 1-500 chars) and lands in the ledger metadata,
 * the audit log, and the user notification.
 */
export function parseAdjustBalance(
  body: Record<string, unknown>,
): { ok: true; value: AdjustBalanceInput } | { ok: false; error: string } {
  for (const key of Object.keys(body)) {
    if (!["amountUsd", "reason", "idempotencyKey"].includes(key)) {
      return { ok: false, error: "validation_failed" };
    }
  }
  const raw = body.amountUsd;
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return { ok: false, error: "invalid_amount" };
  }
  const cents = Math.round(raw * 100);
  if (Math.abs(raw * 100 - cents) > 1e-6) return { ok: false, error: "invalid_amount" };
  if (cents === 0) return { ok: false, error: "invalid_amount" };
  if (Math.abs(cents) > MAX_ADMIN_ADJUSTMENT_USD * 100) {
    return { ok: false, error: "invalid_amount" };
  }
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (!reason || reason.length > MAX_ADJUSTMENT_REASON_LENGTH) {
    return { ok: false, error: "invalid_reason" };
  }
  return { ok: true, value: { amountUsd: cents / 100, reason } };
}

/**
 * Apply an adjustment to a balance in whole cents. A debit that would take the
 * balance below zero is refused (route responds 400 insufficient_balance);
 * credits always apply. Balances are numeric(12,2) so cent arithmetic is exact.
 */
export function applyAdjustment(
  balanceUsd: number,
  amountUsd: number,
): { ok: true; balanceUsd: number } | { ok: false; error: "insufficient_balance" } {
  const balanceCents = Math.round(balanceUsd * 100);
  const amountCents = Math.round(amountUsd * 100);
  const nextCents = balanceCents + amountCents;
  if (nextCents < 0) return { ok: false, error: "insufficient_balance" };
  return { ok: true, balanceUsd: nextCents / 100 };
}

/** Ledger idempotency key namespace for adjustments (see migration 0014). */
export function adjustmentIdempotencyKey(clientKey: string): string {
  return `admin_adjustment:${clientKey}`;
}

// ----------------------------------------------------------------------- ban

export const MAX_BAN_REASON_LENGTH = 500;

export interface BanInput {
  banned: boolean;
  reason: string | null;
}

/** POST /api/admin/users/:id/ban { banned: boolean, reason? } */
export function parseBan(
  body: Record<string, unknown>,
): { ok: true; value: BanInput } | { ok: false; error: string } {
  for (const key of Object.keys(body)) {
    if (!["banned", "reason", "note"].includes(key)) {
      return { ok: false, error: "validation_failed" };
    }
  }
  if (typeof body.banned !== "boolean") return { ok: false, error: "invalid_banned" };
  const raw = body.reason ?? body.note;
  if (raw === undefined || raw === null || raw === "") {
    return { ok: true, value: { banned: body.banned, reason: null } };
  }
  if (typeof raw !== "string") return { ok: false, error: "invalid_reason" };
  const reason = raw.trim();
  if (!reason || reason.length > MAX_BAN_REASON_LENGTH) {
    return { ok: false, error: "invalid_reason" };
  }
  return { ok: true, value: { banned: body.banned, reason } };
}

export function isBanned(user: { banned_at: Date | string | null } | null | undefined): boolean {
  return Boolean(user?.banned_at);
}

// ------------------------------------------------------------ item end/pause

export type ItemStatus = "open" | "drawing" | "sold_out" | "completed" | "rerolled" | "refunded";
export const TERMINAL_ITEM_STATUSES: readonly ItemStatus[] = ["completed", "rerolled", "refunded"];

export type PauseDecision =
  | { action: "pause" } // open + unpaused -> set is_paused
  | { action: "noop" } // already paused (idempotent repeat)
  | { action: "conflict"; error: string }; // non-open items cannot pause

export function decidePause(item: { status: string; is_paused: boolean }): PauseDecision {
  if (item.status !== "open") return { action: "conflict", error: "cannot_pause_non_open_item" };
  return item.is_paused ? { action: "noop" } : { action: "pause" };
}

export type ResumeDecision =
  | { action: "resume" }
  | { action: "noop" } // already unpaused, or terminal (nothing to resume)
  | { action: "conflict"; error: string };

export function decideResume(item: { status: string; is_paused: boolean }): ResumeDecision {
  if (TERMINAL_ITEM_STATUSES.includes(item.status as ItemStatus)) return { action: "noop" };
  if (item.status !== "open") return { action: "conflict", error: "cannot_resume_non_open_item" };
  return item.is_paused ? { action: "resume" } : { action: "noop" };
}

export type EndDecision =
  | { action: "end" } // open (paused or not): claim into drawing + enqueue draw
  | { action: "already_ending" } // drawing/sold_out: draw job exists or reconciler owns it
  | { action: "terminal" }; // completed/rerolled/refunded: return current state

/**
 * POST /api/admin/items/:id/end — end now through the existing deadline logic:
 * the item is claimed to 'drawing' and an execute_draw outbox job is enqueued;
 * the consumer then draws (tickets >= reroll_threshold) or refunds in full,
 * exactly as a natural deadline. Sold-out items already draw as 'complete'.
 * Repeat calls are safe at every stage.
 */
export function decideEnd(item: { status: string }): EndDecision {
  if (TERMINAL_ITEM_STATUSES.includes(item.status as ItemStatus)) return { action: "terminal" };
  if (item.status === "drawing" || item.status === "sold_out") return { action: "already_ending" };
  return { action: "end" };
}

// ----------------------------------------------------------------- broadcast

export const MAX_BROADCAST_TITLE_LENGTH = 100;
export const MAX_BROADCAST_BODY_LENGTH = 2000;
/** Persisted rate limit: at most one broadcast per 5 minutes, 6 per rolling hour. */
export const BROADCAST_MIN_INTERVAL_MS = 5 * 60 * 1000;
export const BROADCAST_MAX_PER_HOUR = 6;
export const BROADCAST_WINDOW_MS = 60 * 60 * 1000;

export interface BroadcastInput {
  title: string;
  body: string;
}

/** POST /api/admin/broadcast { title, body } */
export function parseBroadcast(
  body: Record<string, unknown>,
): { ok: true; value: BroadcastInput } | { ok: false; error: string } {
  for (const key of Object.keys(body)) {
    if (!["title", "body", "idempotencyKey"].includes(key)) {
      return { ok: false, error: "validation_failed" };
    }
  }
  const title = typeof body.title === "string" ? body.title.trim() : "";
  if (!title || title.length > MAX_BROADCAST_TITLE_LENGTH) {
    return { ok: false, error: "invalid_title" };
  }
  const text = typeof body.body === "string" ? body.body.trim() : "";
  if (!text || text.length > MAX_BROADCAST_BODY_LENGTH) {
    return { ok: false, error: "invalid_body" };
  }
  return { ok: true, value: { title, body: text } };
}

/**
 * Rate-limit decision from recent broadcast timestamps (newest first or any
 * order). Returns retryAfterSeconds when limited so the route can answer
 * 429 { error: "broadcast_rate_limited", retryAfterSeconds }.
 */
export function broadcastRateLimit(
  recentCreatedAtMs: number[],
  nowMs: number,
): { allowed: true } | { allowed: false; retryAfterSeconds: number } {
  const sorted = [...recentCreatedAtMs].sort((a, b) => b - a);
  const last = sorted[0];
  if (last !== undefined && nowMs - last < BROADCAST_MIN_INTERVAL_MS) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(
        1,
        Math.ceil((BROADCAST_MIN_INTERVAL_MS - (nowMs - last)) / 1000),
      ),
    };
  }
  const inWindow = sorted.filter((t) => nowMs - t < BROADCAST_WINDOW_MS);
  if (inWindow.length >= BROADCAST_MAX_PER_HOUR) {
    const oldestInWindow = inWindow[inWindow.length - 1] as number;
    return {
      allowed: false,
      retryAfterSeconds: Math.max(
        1,
        Math.ceil((BROADCAST_WINDOW_MS - (nowMs - oldestInWindow)) / 1000),
      ),
    };
  }
  return { allowed: true };
}

// ------------------------------------------------------------------ CSV export

export const EXPORT_KINDS = ["users", "topups", "withdrawals", "tickets"] as const;
export type ExportKind = (typeof EXPORT_KINDS)[number];

export function parseExportKind(file: string): ExportKind | null {
  if (!file.endsWith(".csv")) return null;
  const kind = file.slice(0, -".csv".length);
  return (EXPORT_KINDS as readonly string[]).includes(kind) ? (kind as ExportKind) : null;
}

/**
 * RFC 4180 cell escaping: quote when the value contains a comma, quote, or
 * newline; double embedded quotes. String cells that a spreadsheet would
 * evaluate as a formula (=, +, -, @, tab, CR lead) are neutralised with a
 * leading apostrophe; genuine numbers pass through untouched (a negative
 * balance stays numeric).
 */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  if (typeof value === "boolean") return value ? "true" : "false";
  const text = value instanceof Date ? value.toISOString() : String(value);
  const guarded = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\r\n]/.test(guarded) ? `"${guarded.replace(/"/g, '""')}"` : guarded;
}

export function toCsv(headers: string[], rows: unknown[][]): string {
  const lines = [headers.map(csvCell).join(",")];
  for (const row of rows) lines.push(row.map(csvCell).join(","));
  return lines.join("\r\n") + "\r\n";
}

/** Money cell for exports: fixed 2dp string from a numeric column value. */
export function csvMoney(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  const n = Number(value);
  return Number.isFinite(n) ? roundUsd(n).toFixed(2) : "";
}

/** Header line (with CRLF) for a streamed export; same escaping as toCsv. */
export function csvHeaderLine(headers: string[]): string {
  return headers.map(csvCell).join(",") + "\r\n";
}

/** One chunk of data lines (each CRLF-terminated); empty for no rows. */
export function csvRowsChunk(rows: unknown[][]): string {
  return rows.map((row) => row.map(csvCell).join(",") + "\r\n").join("");
}

export interface CsvExportPage {
  rows: unknown[][];
  /** Id of the last row emitted; the next page keysets strictly after it. */
  lastKey: string | null;
}

/**
 * Streamed CSV export (item 12): header first, then one keyset page per
 * pull, so memory stays at one page instead of the whole export and the
 * client starts receiving immediately. The row cap is enforced exactly:
 * at most `rowCap` data rows are emitted (the route determines the
 * X-Export-Truncated header with a capped count probe before streaming,
 * since headers precede the body). A fetch failure errors the stream —
 * a truncated download, never a silently short "complete" file.
 */
export function createCsvExportStream(options: {
  headers: string[];
  fetchPage: (cursor: string | null, limit: number) => Promise<CsvExportPage>;
  rowCap: number;
  batchSize: number;
}): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let cursor: string | null = null;
  let emitted = 0;
  let headerSent = false;
  let finished = false;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (finished) {
        controller.close();
        return;
      }
      if (!headerSent) {
        headerSent = true;
        controller.enqueue(encoder.encode(csvHeaderLine(options.headers)));
        return;
      }
      if (emitted >= options.rowCap) {
        finished = true;
        controller.close();
        return;
      }
      const want = Math.min(options.batchSize, options.rowCap - emitted);
      const { rows, lastKey } = await options.fetchPage(cursor, want);
      if (rows.length > 0) {
        emitted += rows.length;
        controller.enqueue(encoder.encode(csvRowsChunk(rows)));
      }
      if (rows.length < want || !lastKey) {
        finished = true;
        controller.close();
        return;
      }
      cursor = lastKey;
    },
  });
}
