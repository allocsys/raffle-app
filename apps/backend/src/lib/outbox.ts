import type postgres from "postgres";
import type { DbClient } from "@/lib/db/client";
import type { DrawQueueMessage, Env } from "@/lib/env";

type Sql = postgres.Sql | postgres.TransactionSql;

/**
 * Transactional outbox: call inside the same DB transaction as the state change that needs
 * a queue job. Dispatch happens after commit (dispatchOutbox) and the cron reconciler
 * retries anything still pending, so a failed queue send can't strand work (audit P1).
 */
export async function enqueueOutbox(
  tx: Sql,
  message: DrawQueueMessage,
  delaySeconds = 0,
): Promise<void> {
  await tx`
    insert into outbox_events (type, payload, available_at)
    values (${message.type}, ${tx.json(JSON.parse(JSON.stringify(message)))},
            now() + make_interval(secs => ${delaySeconds}))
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

/** Record a user notification + its delivery job, inside the caller's transaction. */
export async function enqueueNotification(
  tx: Sql,
  input: { userId: string | number; type: string; title: string; body: string; metadata?: Record<string, unknown> },
): Promise<void> {
  const [row] = await tx<{ id: string }[]>`
    insert into notifications (user_id, type, title, body, metadata)
    values (${input.userId}, ${input.type}, ${input.title}, ${input.body},
            ${tx.json(JSON.parse(JSON.stringify(input.metadata ?? {})))})
    returning id
  `;
  if (row) await enqueueOutbox(tx, { type: "send_notification", notificationId: row.id });
}

/** Send pending outbox events to the queue; failures stay pending for the reconciler. */
export async function dispatchOutbox(sql: DbClient, env: Env, limit = 50): Promise<number> {
  const rows = await sql<{ id: string; payload: DrawQueueMessage }[]>`
    select id, payload from outbox_events
    where status = 'pending' and available_at <= now()
    order by created_at asc limit ${limit}
    -- cache-bust: now()
  `;
  let sent = 0;
  for (const row of rows) {
    try {
      if (!processor) throw new Error("outbox processor not registered");
      await processor(row.payload, env);
      await sql`
        update outbox_events set status = 'sent', sent_at = now(), attempts = attempts + 1
        where id = ${row.id} and status = 'pending'
      `;
      sent++;
    } catch (err) {
      console.error("outbox dispatch failed", row.id, err);
      await sql`
        update outbox_events
        set attempts = attempts + 1,
            available_at = now() + interval '1 minute',
            status = case when attempts + 1 >= 20 then 'failed' else 'pending' end
        where id = ${row.id}
      `;
    }
  }
  return sent;
}
