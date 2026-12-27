// Telegram Bot API delivery semantics shared by the outbox consumer and the
// grammY bot: error classification, pacing, and a fetch with a hard timeout.
//
// Classification (best-practices item 2):
//  - 429: rate limited. Honor parameters.retry_after; the caller reschedules
//    WITHOUT burning an attempt.
//  - 400/403: terminal (bad request / bot blocked / chat gone). No retry.
//  - 5xx, network failures, timeouts/aborts, anything unparseable: retryable.

export type TelegramErrorKind = "rate_limited" | "terminal" | "retryable";

export interface TelegramClassification {
  kind: TelegramErrorKind;
  /** Bot API error_code / HTTP status when known. */
  status: number | null;
  /** Seconds to wait before retrying (429 only; defaults to 1 when absent). */
  retryAfterSeconds: number | null;
  message: string;
}

export class TelegramDeliveryError extends Error {
  readonly kind: TelegramErrorKind;
  readonly status: number | null;
  readonly retryAfterSeconds: number | null;

  constructor(classification: TelegramClassification) {
    super(classification.message);
    this.name = "TelegramDeliveryError";
    this.kind = classification.kind;
    this.status = classification.status;
    this.retryAfterSeconds = classification.retryAfterSeconds;
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Classify anything a Telegram send can throw or return:
 *  - grammY GrammyError: { error_code, description, parameters: { retry_after } }
 *  - raw Bot API JSON body: { ok: false, error_code, description, parameters }
 *  - { status, body } / { status, description } wrappers around an HTTP reply
 *  - network/timeout Errors (fetch TypeError, AbortError, TimeoutError, ...)
 * Unknown shapes are retryable: a transient-looking failure must not silently
 * drop a notification, and the outbox attempt cap bounds the retries.
 */
export function classifyTelegramError(input: unknown): TelegramClassification {
  const obj = asRecord(input);
  const body = obj ? asRecord(obj.body) : null;
  const source = body ?? obj;

  const status =
    finiteNumber(source?.error_code) ??
    finiteNumber(obj?.error_code) ??
    finiteNumber(obj?.status) ??
    finiteNumber(source?.status);
  const parameters = asRecord(source?.parameters) ?? asRecord(obj?.parameters);
  const retryAfterRaw = finiteNumber(parameters?.retry_after) ?? finiteNumber(obj?.retry_after);
  const description =
    (typeof source?.description === "string" && source.description) ||
    (typeof obj?.description === "string" && obj.description) ||
    (input instanceof Error ? input.message : null) ||
    (typeof obj?.message === "string" && obj.message) ||
    "telegram send failed";

  if (status === 429) {
    return {
      kind: "rate_limited",
      status,
      retryAfterSeconds: Math.max(1, Math.ceil(retryAfterRaw ?? 1)),
      message: description,
    };
  }
  if (status === 400 || status === 403) {
    return { kind: "terminal", status, retryAfterSeconds: null, message: description };
  }
  return { kind: "retryable", status, retryAfterSeconds: null, message: description };
}

/** Classify and wrap as a throwable TelegramDeliveryError. */
export function telegramError(input: unknown): TelegramDeliveryError {
  return input instanceof TelegramDeliveryError
    ? input
    : new TelegramDeliveryError(classifyTelegramError(input));
}

export const TELEGRAM_FETCH_TIMEOUT_MS = 10_000;

/**
 * fetch with AbortSignal.timeout(10s) on every call, combined with any signal
 * the caller (grammY) already supplied. Used for direct Bot API fetches and
 * as grammY's client.fetch so bot replies get the same hard timeout.
 */
export const telegramFetch: typeof fetch = (input, init) => {
  const timeout = AbortSignal.timeout(TELEGRAM_FETCH_TIMEOUT_MS);
  // grammY may pass a shim signal that AbortSignal.any rejects
  // ("signals[0] is not of type AbortSignal") — that sync throw crashed
  // the process at boot via setChatMenuButton. Only combine real signals.
  const caller = init?.signal;
  const signal =
    caller && caller instanceof AbortSignal ? AbortSignal.any([caller, timeout]) : timeout;
  return fetch(input, { ...init, signal });
};

export interface TelegramPacerOptions {
  /** Global sends per second across all chats (Telegram allows ~30/s). */
  globalPerSecond?: number;
  /** Sends per second to a single chat (Telegram allows ~1/s). */
  perChatPerSecond?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * In-process pacing: slot reservation, not a leaky bucket queue. Each acquire
 * synchronously reserves the next global slot and the next slot for that chat
 * (so concurrent callers cannot reserve the same slot), then sleeps until its
 * slot. ~25/s global + 1/s per chat keeps us under Telegram's limits without
 * serializing unrelated chats behind one slow recipient.
 */
export class TelegramPacer {
  private readonly globalIntervalMs: number;
  private readonly perChatIntervalMs: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private nextGlobalAt = 0;
  private readonly nextChatAt = new Map<string, number>();

  constructor(options: TelegramPacerOptions = {}) {
    this.globalIntervalMs = 1000 / (options.globalPerSecond ?? 25);
    this.perChatIntervalMs = 1000 / (options.perChatPerSecond ?? 1);
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  async acquire(chatId: string | number): Promise<void> {
    const key = String(chatId);
    const now = this.now();
    const slot = Math.max(now, this.nextGlobalAt, this.nextChatAt.get(key) ?? 0);
    // Reserve before awaiting: this is the mutual-exclusion point.
    this.nextGlobalAt = slot + this.globalIntervalMs;
    this.nextChatAt.set(key, slot + this.perChatIntervalMs);
    if (this.nextChatAt.size > 10_000) this.prune(now);
    const waitMs = slot - now;
    if (waitMs > 0) await this.sleep(waitMs);
  }

  private prune(now: number): void {
    for (const [key, at] of this.nextChatAt) {
      if (at <= now) this.nextChatAt.delete(key);
    }
  }
}

/** Shared pacer for every Telegram send in this process. */
export const telegramPacer = new TelegramPacer();
