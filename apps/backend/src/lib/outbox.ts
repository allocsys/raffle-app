import type postgres from "postgres";
import { logger, reportError } from "@/lib/logger";
import type { DbClient } from "@/lib/db/client";
import type { DrawQueueMessage, Env } from "@/lib/env";
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  shouldDeliver,
  type NotificationPreferences,
} from "@/lib/notificationPrefs";
import { TelegramDeliveryError } from "@/lib/telegramDelivery";
import { notificationExpiresAt } from "@/lib/notificationStaleness";
import {
  effectiveLanguage,
  pickLocalized,
  type Language,
  type LocalizedNotification,
} from "@/lib/i18n";

type Sql = postgres.Sql | postgres.TransactionSql;

// Queue-core constants (best-practices items 1/3/7).
export const OUTBOX_BATCH_SIZE = 50;
export const OUTBOX_CONCURRENCY = 5;
export const OUTBOX_TIME_BUDGET_MS = 25_000;
export const OUTBOX_LEASE_MS = 5 * 60_000;
export const OUTBOX_MAX_ATTEMPTS = 20;

/** Priority lanes, lower = sooner: executeDraw > poll > draw push > transactional > broadcast/watchlist. */
export const OUTBOX_PRIORITY = {
  executeDraw: 0,
  poll: 10,
  draw: 15,
  transactional: 20,
  broadcast: 30,
} as const;

/**
 * Dedupe key for a queue message: at most one live (pending/processing) job
 * per key, enforced by the partial unique index in migration 0015.
 * Stars polls carry their generation (pollAttempt): the next poll is enqueued
 * while the current one is still 'processing', so a bare topup key would
 * conflict with itself and kill the chain; per-generation keys still collapse
 * duplicate enqueues of the same generation.
 */
export function dedupeKeyForMessage(message: DrawQueueMessage): string {
  switch (message.type) {
    case "execute_draw":
      return `execute_draw:${message.itemId}`;
    case "poll_payment_confirmation":
      return `poll_stars_topup:${message.topupRequestId}:${message.pollAttempt ?? 0}`;
    case "send_notification":
      return `send_notification:${message.notificationId}`;
  }
}

export function priorityForMessage(message: DrawQueueMessage, notificationType?: string): number {
  switch (message.type) {
    case "execute_draw":
      return OUTBOX_PRIORITY.executeDraw;
    case "poll_payment_confirmation":
      return OUTBOX_PRIORITY.poll;
    case "send_notification":
      if (notificationType?.startsWith("draw_")) return OUTBOX_PRIORITY.draw;
      return notificationType === "announcement" ||
        notificationType?.startsWith("marketing") ||
        notificationType?.startsWith("promo") ||
        notificationType?.startsWith("watchlist_")
        ? OUTBOX_PRIORITY.broadcast
        : OUTBOX_PRIORITY.transactional;
  }
}

/**
 * Retry backoff with equal jitter: base 30s doubling per attempt, capped at
 * 15min; the actual delay is base/2 + random*base/2, so retries spread out
 * instead of stampeding in lockstep after an outage.
 */
export function backoffSeconds(attempt: number, random: () => number = Math.random): number {
  const base = Math.min(900, 30 * 2 ** Math.max(0, attempt - 1));
  return Math.round(base / 2 + random() * (base / 2));
}

/** Truncated, token-redacted error text for outbox_events.last_error / DLQ. */
export function truncateError(err: unknown, maxLength = 500): string {
  const raw = err instanceof Error ? err.message : String(err);
  const redacted = raw.replace(/bot[0-9]+:[A-Za-z0-9_-]+/g, "bot<redacted>");
  return redacted.length > maxLength ? redacted.slice(0, maxLength) : redacted;
}

/**
 * Transactional outbox: call inside the same DB transaction as the state change that needs
 * a queue job. Dispatch happens after commit (dispatchOutbox) and the cron reconciler
 * retries anything still pending, so a failed queue send can't strand work (audit P1).
 * A duplicate live job (same dedupe key pending/processing) is a no-op.
 */
export async function enqueueOutbox(
  tx: Sql,
  message: DrawQueueMessage,
  delaySeconds = 0,
  options: { notificationType?: string } = {},
): Promise<void> {
  await tx`
    insert into outbox_events (type, payload, available_at, dedupe_key, priority)
    values (${message.type}, ${tx.json(JSON.parse(JSON.stringify(message)))},
            now() + make_interval(secs => ${delaySeconds}),
            ${dedupeKeyForMessage(message)},
            ${priorityForMessage(message, options.notificationType)})
    on conflict (dedupe_key)
      where dedupe_key is not null and status in ('pending', 'processing')
      do nothing
  `;
}

/** enqueueOutbox for many jobs in one insert (same dedupe and priority rules). */
export async function enqueueOutboxMany(
  tx: Sql,
  jobs: { message: DrawQueueMessage; notificationType?: string }[],
): Promise<void> {
  if (jobs.length === 0) return;
  const rows = jobs.map(({ message, notificationType }) => ({
    type: message.type,
    payload: message,
    dedupe_key: dedupeKeyForMessage(message),
    priority: priorityForMessage(message, notificationType),
  }));
  await tx`
    insert into outbox_events (type, payload, dedupe_key, priority)
    select r.type, r.payload, r.dedupe_key, r.priority
    from jsonb_to_recordset(${tx.json(JSON.parse(JSON.stringify(rows)))})
      as r(type text, payload jsonb, dedupe_key text, priority int)
    on conflict (dedupe_key)
      where dedupe_key is not null and status in ('pending', 'processing')
      do nothing
  `;
}

// In-process job processor, registered by the server entrypoint (no external queue
// on Render). dispatchOutbox executes pending events through it; failures stay
// pending with backoff and the reconciler interval retries them.
type OutboxProcessor = (message: DrawQueueMessage, env: Env) => Promise<void>;
let processor: OutboxProcessor | null = null;
export function setOutboxProcessor(fn: OutboxProcessor): void {
  processor = fn;
}

export async function loadNotificationPreferences(
  sql: Sql,
  userId: string | number,
): Promise<NotificationPreferences> {
  const [row] = await sql<
    { draw_results: boolean; wallet_activity: boolean; marketing: boolean }[]
  >`select draw_results, wallet_activity, marketing
    from notification_preferences where user_id = ${userId}`;
  if (!row) return { ...DEFAULT_NOTIFICATION_PREFERENCES };
  return {
    drawResults: row.draw_results,
    walletActivity: row.wallet_activity,
    marketing: row.marketing,
  };
}

/**
 * Record a user notification + its delivery job, inside the caller's transaction.
 * Preferences are honoured here: a muted category is recorded in-app with status
 * 'skipped' and gets no Telegram delivery job.
 */
export async function enqueueNotification(
  tx: Sql,
  input: {
    userId: string | number;
    type: string;
    /** Pre-built en+fa template text (lib/i18n.ts); recipient language wins. */
    text?: LocalizedNotification;
    /** Raw title/body, only for unlocalized system text. Prefer `text`. */
    title?: string;
    body?: string;
    metadata?: Record<string, unknown>;
  },
): Promise<void> {
  // One row read inside the caller's transaction: preferences + language.
  // No caching — a language change applies to the next notification.
  const [row0] = await tx<
    {
      draw_results: boolean | null;
      wallet_activity: boolean | null;
      marketing: boolean | null;
      language: string | null;
    }[]
  >`select p.draw_results, p.wallet_activity, p.marketing, u.language
    from users u
    left join notification_preferences p on p.user_id = u.telegram_id
    where u.telegram_id = ${input.userId}`;
  const prefs: NotificationPreferences =
    row0 && row0.draw_results !== null
      ? {
          drawResults: row0.draw_results,
          walletActivity: row0.wallet_activity ?? DEFAULT_NOTIFICATION_PREFERENCES.walletActivity,
          marketing: row0.marketing ?? DEFAULT_NOTIFICATION_PREFERENCES.marketing,
        }
      : { ...DEFAULT_NOTIFICATION_PREFERENCES };
  const language: Language = effectiveLanguage(row0?.language);
  const localized = input.text ? pickLocalized(input.text, language) : null;
  const title = localized?.title ?? input.title ?? "";
  const body = localized?.body ?? input.body ?? "";
  const deliver = shouldDeliver(input.type, prefs);
  const [row] = await tx<{ id: string }[]>`
    insert into notifications (user_id, type, title, body, metadata, status, expires_at)
    values (${input.userId}, ${input.type}, ${title}, ${body},
            ${tx.json(JSON.parse(JSON.stringify(input.metadata ?? {})))},
            ${deliver ? "pending" : "skipped"},
            ${notificationExpiresAt(input.type)})
    returning id
  `;
  if (row && deliver) {
    await enqueueOutbox(tx, { type: "send_notification", notificationId: row.id }, 0, {
      notificationType: input.type,
    });
  }
}

/**
 * enqueueNotification for a batch: one preference/language read, one
 * notifications insert, one outbox insert, however many recipients.
 */
export async function enqueueNotifications(
  tx: Sql,
  inputs: {
    userId: string | number;
    type: string;
    text: LocalizedNotification;
    metadata?: Record<string, unknown>;
  }[],
): Promise<void> {
  if (inputs.length === 0) return;
  const userIds = [...new Set(inputs.map((i) => String(i.userId)))];
  const users = await tx<
    {
      telegram_id: string;
      draw_results: boolean | null;
      wallet_activity: boolean | null;
      marketing: boolean | null;
      language: string | null;
    }[]
  >`select u.telegram_id, p.draw_results, p.wallet_activity, p.marketing, u.language
    from users u
    left join notification_preferences p on p.user_id = u.telegram_id
    where u.telegram_id = any(${userIds}::bigint[])`;
  const byUser = new Map(users.map((u) => [String(u.telegram_id), u]));
  const rows = inputs.map((input) => {
    const user = byUser.get(String(input.userId));
    const prefs: NotificationPreferences =
      user && user.draw_results !== null
        ? {
            drawResults: user.draw_results,
            walletActivity: user.wallet_activity ?? DEFAULT_NOTIFICATION_PREFERENCES.walletActivity,
            marketing: user.marketing ?? DEFAULT_NOTIFICATION_PREFERENCES.marketing,
          }
        : { ...DEFAULT_NOTIFICATION_PREFERENCES };
    const { title, body } = pickLocalized(input.text, effectiveLanguage(user?.language));
    return {
      user_id: String(input.userId),
      type: input.type,
      title,
      body,
      metadata: input.metadata ?? {},
      status: shouldDeliver(input.type, prefs) ? "pending" : "skipped",
      // Sent as text; Postgres casts it back to timestamptz.
      expires_at: notificationExpiresAt(input.type),
    };
  });
  const inserted = await tx<{ id: string; type: string; status: string }[]>`
    insert into notifications (user_id, type, title, body, metadata, status, expires_at)
    select r.user_id, r.type, r.title, r.body, r.metadata, r.status, r.expires_at
    from jsonb_to_recordset(${tx.json(JSON.parse(JSON.stringify(rows)))})
      as r(user_id bigint, type text, title text, body text, metadata jsonb,
           status text, expires_at timestamptz)
    returning id, type, status
  `;
  await enqueueOutboxMany(
    tx,
    inserted
      .filter((n) => n.status === "pending")
      .map((n) => ({
        message: { type: "send_notification" as const, notificationId: n.id },
        notificationType: n.type,
      })),
  );
}

interface ClaimedJob {
  id: string;
  payload: DrawQueueMessage;
  attempts: number;
  priority: number;
  available_at: Date;
  created_at: Date;
}

/**
 * Claim one batch: reap expired leases, then flip due pending rows to
 * 'processing' under FOR UPDATE SKIP LOCKED so concurrent dispatchers (inline
 * fire-and-forget + reconciler + another instance) never take the same job.
 * The batch shares one claim_token; only the holder may mark its rows.
 */
async function claimBatch(
  sql: DbClient,
  batchSize: number,
): Promise<{ jobs: ClaimedJob[]; claimToken: string }> {
  const claimToken = crypto.randomUUID();
  const jobs = await sql.begin(async (tx) => {
    await tx`
      update outbox_events
      set status = 'pending', claimed_at = null, claim_token = null
      where status = 'processing'
        and (claimed_at is null or claimed_at < now() - make_interval(secs => ${OUTBOX_LEASE_MS / 1000}))
    `;
    return tx<ClaimedJob[]>`
      update outbox_events o
      set status = 'processing', claimed_at = now(), claim_token = ${claimToken}
      where o.id in (
        select id from outbox_events
        where status = 'pending' and available_at <= now()
        order by priority asc, available_at asc, created_at asc, id asc
        limit ${batchSize}
        for update skip locked
      )
      returning o.id, o.payload, o.attempts, o.priority, o.available_at, o.created_at
    `;
  });
  jobs.sort(
    (a, b) =>
      a.priority - b.priority ||
      new Date(a.available_at).getTime() - new Date(b.available_at).getTime() ||
      new Date(a.created_at).getTime() - new Date(b.created_at).getTime(),
  );
  return { jobs, claimToken };
}

async function runJob(
  sql: DbClient,
  env: Env,
  job: ClaimedJob,
  claimToken: string,
): Promise<boolean> {
  try {
    if (!processor) throw new Error("outbox processor not registered");
    await processor(job.payload, env);
    const marked = await sql`
      update outbox_events
      set status = 'sent', sent_at = now(), attempts = attempts + 1,
          claimed_at = null, claim_token = null, last_error = null
      where id = ${job.id} and status = 'processing' and claim_token = ${claimToken}
    `;
    return marked.count > 0;
  } catch (err) {
    const lastError = truncateError(err);
    if (err instanceof TelegramDeliveryError && err.kind === "rate_limited") {
      // Honor retry_after without burning an attempt.
      const delay = Math.max(1, err.retryAfterSeconds ?? 1);
      logger.warn("outbox_dispatch_rate_limited", {
        jobId: job.id,
        jobType: job.payload.type,
        lastError,
      });
      await sql`
        update outbox_events
        set status = 'pending',
            available_at = now() + make_interval(secs => ${delay}),
            claimed_at = null, claim_token = null, last_error = ${lastError}
        where id = ${job.id} and status = 'processing' and claim_token = ${claimToken}
      `;
      return false;
    }
    logger.error("outbox_dispatch_failed", { jobId: job.id, jobType: job.payload.type, err });
    const attempts = job.attempts + 1;
    const terminal = err instanceof TelegramDeliveryError && err.kind === "terminal";
    const failed = terminal || attempts >= OUTBOX_MAX_ATTEMPTS;
    await sql`
      update outbox_events
      set attempts = ${attempts},
          status = ${failed ? "failed" : "pending"},
          available_at = now() + make_interval(secs => ${backoffSeconds(attempts)}),
          claimed_at = null, claim_token = null, last_error = ${lastError}
      where id = ${job.id} and status = 'processing' and claim_token = ${claimToken}
    `;
    return false;
  }
}

export interface DispatchOptions {
  concurrency?: number;
  timeBudgetMs?: number;
  now?: () => number;
}

/**
 * Drain due outbox events: claim batches of <=50 in priority order, run each
 * batch with bounded concurrency, and keep claiming until the queue is empty
 * or the ~25s time budget runs out (the reconciler tick picks up the rest).
 * `limit` caps the batch size (legacy callers passed a row limit).
 * Returns how many jobs completed successfully in this tick.
 */
export async function dispatchOutbox(
  sql: DbClient,
  env: Env,
  limit = OUTBOX_BATCH_SIZE,
  options: DispatchOptions = {},
): Promise<number> {
  const batchSize = Math.max(1, Math.min(limit, OUTBOX_BATCH_SIZE));
  const concurrency = Math.max(1, options.concurrency ?? OUTBOX_CONCURRENCY);
  const now = options.now ?? Date.now;
  const deadline = now() + (options.timeBudgetMs ?? OUTBOX_TIME_BUDGET_MS);
  let sent = 0;
  for (;;) {
    const { jobs, claimToken } = await claimBatch(sql, batchSize);
    if (jobs.length === 0) break;
    let next = 0;
    const workers = Array.from({ length: Math.min(concurrency, jobs.length) }, async () => {
      for (;;) {
        const job = jobs[next++];
        if (!job) return;
        if (await runJob(sql, env, job, claimToken)) sent++;
      }
    });
    await Promise.all(workers);
    if (jobs.length < batchSize || now() >= deadline) break;
  }
  return sent;
}

/**
 * Fire-and-forget inline dispatch for request handlers: the response must not
 * wait on Telegram/draw work. Failures are logged; the reconciler retries
 * anything still pending. Cron/reconciler paths keep awaiting dispatchOutbox.
 */
// In-flight fire-and-forget dispatches, tracked so graceful shutdown
// (item 10, server.ts) can drain them within its budget instead of
// abandoning a claimed batch mid-flight (the lease reaper would recover
// it, but draining is cleaner and faster).
const inflightDispatches = new Set<Promise<unknown>>();

export function dispatchOutboxSoon(sql: DbClient, env: Env): void {
  const promise = dispatchOutbox(sql, env).catch((err) =>
    reportError(err, { msg: "outbox_dispatch_failed" }, env),
  );
  inflightDispatches.add(promise);
  void promise.finally(() => inflightDispatches.delete(promise));
}

/** Wait for in-flight inline dispatches, up to timeoutMs. */
export async function awaitInflightDispatches(timeoutMs: number): Promise<void> {
  if (inflightDispatches.size === 0) return;
  await Promise.race([
    Promise.allSettled([...inflightDispatches]),
    new Promise((resolve) => setTimeout(resolve, timeoutMs)),
  ]);
}
