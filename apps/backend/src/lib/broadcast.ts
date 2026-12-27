import type { DbClient } from "@/lib/db/client";
import { broadcastRateLimit } from "@/lib/adminControl";
import { writeAdminAudit } from "@/lib/audit";
import { deliverableExpr } from "@/lib/fanout";
import { priorityForMessage } from "@/lib/outbox";
import { notificationExpiresAt } from "@/lib/notificationStaleness";

// Admin broadcast fan-out (best-practices item 9): chunked by telegram_id
// keyset range, ~5k users per transaction, instead of one transaction over
// every user. Semantics preserved from the single-transaction version:
//  - 'announcement' is marketing-category: Telegram delivery only for users
//    with marketing preference on; everyone else gets the in-app record as
//    'skipped'. recipients = deliverable count, totalUsers = all records.
//  - Persisted rate limit (1/5min, 6/hour) is checked once, when the
//    broadcast row is created (first chunk); resuming never re-consumes it.
//  - Idempotency-Key (migration 0015): replaying a completed broadcast
//    returns its stored counts and fans out nothing. Replaying an
//    INCOMPLETE one (a previous attempt died mid-fan-out) resumes from the
//    persisted cursor with the original title/body.
//  - Each chunk transaction atomically inserts that chunk's notifications +
//    outbox jobs and advances fanout_cursor_user_id + counts, so a chunk
//    failure rolls the whole chunk back and a retry redoes exactly that
//    chunk. A partial unique index on (broadcastId, user_id) for
//    announcement notifications (migration 0015) is the belt-and-braces
//    guard: even an overlapping retry can never create a second record for
//    the same user, and conflict-skipped rows are not counted twice.
//  - Counts are therefore exact at completion. Users who register mid-
//    fan-out with a telegram_id above the cursor are included when reached;
//    one registering below the cursor is not (the old single-transaction
//    snapshot included everyone registered before it started).
//  - The audit row is written in the transaction that completes the
//    fan-out, with final counts. Without an Idempotency-Key a mid-fan-out
//    failure leaves a partial broadcast that cannot be identified for
//    resume — clients that need resumability must send the key.

export const BROADCAST_CHUNK_SIZE = 5000;

export type BroadcastResult =
  | {
      broadcastId: string;
      recipients: number;
      totalUsers: number;
      skipped: number;
      idempotentReplay?: true;
      resumed?: true;
    }
  | { error: "broadcast_rate_limited"; status: 429; retryAfterSeconds: number };

interface BroadcastRow {
  id: string;
  title: string;
  body: string;
  recipients: number;
  total_users: number;
  fanout_cursor_user_id: string | null;
  fanout_completed_at: Date | null;
}

export async function runBroadcast(
  sql: DbClient,
  input: {
    adminId: string;
    title: string;
    body: string;
    idempotencyKey?: string | null;
    chunkSize?: number;
  },
): Promise<BroadcastResult> {
  const chunkSize = Math.max(1, input.chunkSize ?? BROADCAST_CHUNK_SIZE);

  // Phase 1 (one transaction, advisory-locked): replay/resume lookup, rate
  // check for a new broadcast, and the broadcast row itself.
  const phase1 = await sql.begin(async (tx) => {
    // Serialize broadcast creation so concurrent admins can't both pass the
    // rate check or create two rows for one idempotency key.
    await tx`select pg_advisory_xact_lock(hashtext('admin_broadcast'))`;
    if (input.idempotencyKey) {
      const [existing] = await tx<BroadcastRow[]>`
        select id, title, body, recipients, total_users,
               fanout_cursor_user_id, fanout_completed_at
        from admin_broadcasts where idempotency_key = ${input.idempotencyKey}
      `;
      if (existing) {
        if (existing.fanout_completed_at) {
          return {
            kind: "replay" as const,
            broadcastId: existing.id,
            recipients: existing.recipients,
            totalUsers: existing.total_users,
          };
        }
        return {
          kind: "resume" as const,
          broadcastId: existing.id,
          title: existing.title,
          body: existing.body,
          // A legacy (pre-chunking) broadcast has no cursor but final
          // counts and an audit row already; don't audit it twice.
          auditOnComplete: existing.fanout_cursor_user_id !== null || existing.total_users === 0,
        };
      }
    }
    const recent = await tx<{ created_at: Date }[]>`
      select created_at from admin_broadcasts
      where created_at > now() - interval '1 hour'
      order by created_at desc limit 20
    `;
    const limit = broadcastRateLimit(
      recent.map((r) => new Date(r.created_at).getTime()),
      Date.now(),
    );
    if (!limit.allowed) {
      return {
        kind: "rate_limited" as const,
        retryAfterSeconds: limit.retryAfterSeconds,
      };
    }
    const [broadcast] = await tx<{ id: string }[]>`
      insert into admin_broadcasts (admin_id, title, body, idempotency_key)
      values (${input.adminId}, ${input.title}, ${input.body}, ${input.idempotencyKey ?? null})
      returning id
    `;
    if (!broadcast) throw new Error("broadcast insert failed");
    return {
      kind: "created" as const,
      broadcastId: broadcast.id,
      title: input.title,
      body: input.body,
      auditOnComplete: true,
    };
  });

  if (phase1.kind === "rate_limited") {
    return {
      error: "broadcast_rate_limited",
      status: 429,
      retryAfterSeconds: phase1.retryAfterSeconds,
    };
  }
  if (phase1.kind === "replay") {
    return {
      broadcastId: phase1.broadcastId,
      recipients: phase1.recipients,
      totalUsers: phase1.totalUsers,
      skipped: phase1.totalUsers - phase1.recipients,
      idempotentReplay: true,
    };
  }

  // Phase 2: chunk transactions until a short chunk completes the fan-out.
  const priority = priorityForMessage(
    { type: "send_notification", notificationId: "" },
    "announcement",
  );
  for (;;) {
    const chunk = await sql.begin(async (tx) => {
      // Same advisory lock per chunk: concurrent resumes of this broadcast
      // (or another broadcast's chunks) serialize instead of racing the
      // cursor; the row lock below makes the read-modify-write atomic.
      // Item 10: pool lock_timeout is 5s; waiting for another broadcast's
      // chunk is legitimate queueing, so allow 30s in this transaction.
      await tx`set local lock_timeout = '30s'`;
      await tx`select pg_advisory_xact_lock(hashtext('admin_broadcast'))`;
      const [row] = await tx<BroadcastRow[]>`
        select id, title, body, recipients, total_users,
               fanout_cursor_user_id, fanout_completed_at
        from admin_broadcasts where id = ${phase1.broadcastId} for update
      `;
      if (!row) throw new Error("broadcast row vanished mid-fan-out");
      if (row.fanout_completed_at) {
        return { done: true, recipients: row.recipients, totalUsers: row.total_users };
      }
      const cursor = row.fanout_cursor_user_id;
      const [counts] = await tx<
        {
          chunk_count: string;
          last_user_id: string | null;
          inserted_total: string;
          inserted_recipients: string;
        }[]
      >`
        with chunk as (
          select telegram_id from users
          where (${cursor}::bigint is null or telegram_id > ${cursor}::bigint)
          order by telegram_id asc
          limit ${chunkSize}
        ), inserted as (
          insert into notifications (user_id, type, title, body, metadata, status, expires_at)
          select c.telegram_id, 'announcement', ${phase1.title}, ${phase1.body},
                 jsonb_build_object('broadcastId', ${phase1.broadcastId}::text),
                 case when ${deliverableExpr(tx, "announcement")} then 'pending' else 'skipped' end,
                 ${notificationExpiresAt("announcement")}
          from chunk c
          left join notification_preferences p on p.user_id = c.telegram_id
          on conflict ((metadata->>'broadcastId'), user_id)
            where type = 'announcement' and metadata ? 'broadcastId'
            do nothing
          returning id, status
        ), queued as (
          insert into outbox_events (type, payload, dedupe_key, priority)
          select 'send_notification',
                 jsonb_build_object('type', 'send_notification', 'notificationId', id::text),
                 'send_notification:' || id::text,
                 ${priority}
          from inserted where status = 'pending'
          on conflict (dedupe_key)
            where dedupe_key is not null and status in ('pending', 'processing')
            do nothing
          returning id
        )
        select (select count(*) from chunk) as chunk_count,
               (select max(telegram_id) from chunk) as last_user_id,
               (select count(*) from inserted) as inserted_total,
               (select count(*) from inserted where status = 'pending') as inserted_recipients
      `;
      const chunkCount = Number(counts?.chunk_count ?? 0);
      const done = chunkCount < chunkSize;
      const [updated] = await tx<{ recipients: number; total_users: number }[]>`
        update admin_broadcasts
        set recipients = recipients + ${Number(counts?.inserted_recipients ?? 0)},
            total_users = total_users + ${Number(counts?.inserted_total ?? 0)},
            fanout_cursor_user_id = coalesce(${counts?.last_user_id ?? null}::bigint,
                                             fanout_cursor_user_id),
            fanout_completed_at = ${done ? tx`now()` : tx`fanout_completed_at`}
        where id = ${phase1.broadcastId}
        returning recipients, total_users
      `;
      const recipients = updated?.recipients ?? row.recipients;
      const totalUsers = updated?.total_users ?? row.total_users;
      if (done && phase1.auditOnComplete) {
        await writeAdminAudit(tx, {
          adminId: input.adminId,
          action: "admin.broadcast",
          entityType: "broadcast",
          entityId: phase1.broadcastId,
          metadata: {
            title: phase1.title,
            recipients,
            totalUsers,
            skipped: totalUsers - recipients,
          },
        });
      }
      return { done, recipients, totalUsers };
    });
    if (chunk.done) {
      return {
        broadcastId: phase1.broadcastId,
        recipients: chunk.recipients,
        totalUsers: chunk.totalUsers,
        skipped: chunk.totalUsers - chunk.recipients,
        ...(phase1.kind === "resume" ? { resumed: true as const } : {}),
      };
    }
  }
}
