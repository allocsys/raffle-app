// Batched data retention (item 29). Deletes ONLY operational history:
// sent outbox rows, read notifications, old admin audit rows, old item
// views. NEVER money/ledger data: wallet_transactions, tickets, draws,
// top-ups, withdrawals, KYC and referrals are not touched here, at any
// age. Pending/processing/failed outbox rows and unread or non-terminal
// notifications are also never deleted (failed = DLQ evidence).
//
// Bounded: each table deletes in batches of RETENTION_BATCH_SIZE, at most
// RETENTION_MAX_BATCHES batches per run, and the reconciler runs it at
// most hourly (see queues/consumer.ts) -- a huge backlog drains over
// successive runs instead of one long delete locking tables.
import type postgres from "postgres";

type Sql = postgres.Sql | postgres.TransactionSql;

export const RETENTION_BATCH_SIZE = 1000;
export const RETENTION_MAX_BATCHES = 5;
export const RETENTION_INTERVAL_MS = 60 * 60_000;

export const RETENTION_DAYS = {
  /** Sent outbox rows: delivery proof only needs a short window. */
  sentOutbox: 30,
  /** Read notifications (terminal status only). */
  readNotifications: 90,
  /** Admin audit log: keep a year for dispute/admin-action review. */
  auditLog: 365,
  /** Item views: dedupe window is per-day; history is analytics only. */
  itemViews: 180,
} as const;

export interface RetentionCounts {
  sentOutbox: number;
  readNotifications: number;
  auditLog: number;
  itemViews: number;
}

export function retentionCutoffs(
  now: Date = new Date(),
): Record<keyof typeof RETENTION_DAYS, Date> {
  const day = 24 * 60 * 60_000;
  return {
    sentOutbox: new Date(now.getTime() - RETENTION_DAYS.sentOutbox * day),
    readNotifications: new Date(now.getTime() - RETENTION_DAYS.readNotifications * day),
    auditLog: new Date(now.getTime() - RETENTION_DAYS.auditLog * day),
    itemViews: new Date(now.getTime() - RETENTION_DAYS.itemViews * day),
  };
}

/** Run one delete statement in bounded batches until drained or capped. */
async function batched(
  deleteBatch: () => Promise<{ count: number }>,
  batchSize: number,
  maxBatches: number,
): Promise<number> {
  let total = 0;
  for (let i = 0; i < maxBatches; i += 1) {
    const { count } = await deleteBatch();
    total += count;
    if (count < batchSize) break;
  }
  return total;
}

export async function runRetention(
  sql: Sql,
  options: { now?: Date; batchSize?: number; maxBatches?: number } = {},
): Promise<RetentionCounts> {
  const batchSize = options.batchSize ?? RETENTION_BATCH_SIZE;
  const maxBatches = options.maxBatches ?? RETENTION_MAX_BATCHES;
  const cutoffs = retentionCutoffs(options.now);

  const sentOutbox = await batched(
    () => sql`
      delete from outbox_events
      where id in (
        select id from outbox_events
        where status = 'sent' and coalesce(sent_at, created_at) < ${cutoffs.sentOutbox}
        order by coalesce(sent_at, created_at) asc limit ${batchSize}
      )`,
    batchSize,
    maxBatches,
  );
  const readNotifications = await batched(
    () => sql`
      delete from notifications
      where id in (
        select id from notifications
        where read_at is not null and read_at < ${cutoffs.readNotifications}
          and status in ('sent', 'skipped', 'failed')
        order by read_at asc limit ${batchSize}
      )`,
    batchSize,
    maxBatches,
  );
  const auditLog = await batched(
    () => sql`
      delete from admin_audit_log
      where id in (
        select id from admin_audit_log
        where created_at < ${cutoffs.auditLog}
        order by created_at asc limit ${batchSize}
      )`,
    batchSize,
    maxBatches,
  );
  const itemViews = await batched(
    () => sql`
      delete from item_views
      where (item_id, user_id, viewed_on) in (
        select item_id, user_id, viewed_on from item_views
        where viewed_on < ${cutoffs.itemViews.toISOString().slice(0, 10)}::date
        order by viewed_on asc limit ${batchSize}
      )`,
    batchSize,
    maxBatches,
  );
  return { sentOutbox, readNotifications, auditLog, itemViews };
}
