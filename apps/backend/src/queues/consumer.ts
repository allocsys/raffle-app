import type postgres from "postgres";
import type { Env, DrawQueueMessage } from "@/lib/env";
import { createDbClient, type DbClient } from "@/lib/db/client";
import type { ItemRow, WalletTopupRequestRow } from "@/lib/db/types";
import {
  generateDrawSeed,
  selectWinningTicket,
  sha256Hex,
  type DrawTranscript,
} from "@/lib/draw/fairness";
import {
  dispatchOutbox,
  enqueueNotification,
  enqueueOutbox,
  loadNotificationPreferences,
} from "@/lib/outbox";
import { shouldDeliver } from "@/lib/notificationPrefs";
import {
  ALMOST_FULL_THRESHOLD_RATIO,
  ENDING_SOON_WINDOW_MS,
  watchlistAlertKinds,
  watchlistAlertNotification,
} from "@/lib/gapfill";

// In-process job processor + reconciler (Render: no external queue/cron).
//  - execute_draw: commit-reveal draw / reroll / refund (idempotent).
//  - poll_payment_confirmation: BOUNDED Stars expiry check (manual top-ups are never
//    polled; admins resolve them). No infinite re-enqueue (audit P1).
//  - send_notification: Telegram sendMessage delivery for notification records.
// Reconciler interval (checkDeadlines): claims past-deadline items into the outbox, re-enqueues draws
// for sold_out/drawing items that somehow lack one, expires stale Stars requests, and
// dispatches pending outbox events.

export async function processMessage(body: DrawQueueMessage, env: Env): Promise<void> {
  switch (body.type) {
    case "execute_draw":
      return executeDraw(body.itemId, env);
    case "poll_payment_confirmation":
      return pollPaymentConfirmation(body.topupRequestId, env);
    case "send_notification":
      return sendNotification(body.notificationId, env);
  }
}

const MAX_POLL_ATTEMPTS = 12;

async function pollPaymentConfirmation(topupRequestId: string, env: Env): Promise<void> {
  const sql = createDbClient(env);
  const [request] = await sql<WalletTopupRequestRow[]>`
    select * from wallet_topup_requests where id = ${topupRequestId}
    -- cache-bust: now()
  `;
  if (!request || request.status !== "pending") return;
  // Manual top-ups wait for an admin, never for polling.
  if (request.method !== "stars") return;

  const expired =
    (request.expires_at && new Date(request.expires_at).getTime() <= Date.now()) ||
    request.poll_attempts >= MAX_POLL_ATTEMPTS;
  if (expired) {
    await sql`
      update wallet_topup_requests set status = 'expired'
      where id = ${topupRequestId} and status = 'pending'
    `;
    return;
  }
  await sql`
    update wallet_topup_requests set poll_attempts = poll_attempts + 1 where id = ${topupRequestId}
  `;
  // Delayed, bounded re-check (5 min apart, max MAX_POLL_ATTEMPTS). Confirmation itself
  // arrives via the successful_payment webhook; this only drives expiry.
  await sql.begin(async (tx) => {
    await enqueueOutbox(tx, { type: "poll_payment_confirmation", topupRequestId }, 300);
  });
}

async function sendNotification(notificationId: string, env: Env): Promise<void> {
  const sql = createDbClient(env);
  const [n] = await sql<
    { user_id: string; type: string; title: string; body: string; status: string; attempts: number }[]
  >`
    select user_id, type, title, body, status, attempts from notifications where id = ${notificationId}
    -- cache-bust: now()
  `;
  if (!n || n.status === "sent" || n.status === "skipped") return;
  // Re-check preferences at delivery time (user may have muted since enqueue).
  const prefs = await loadNotificationPreferences(sql, n.user_id);
  if (!shouldDeliver(n.type, prefs)) {
    await sql`update notifications set status = 'skipped' where id = ${notificationId}`;
    return;
  }
  try {
    const res = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: n.user_id, text: `${n.title}\n${n.body}` }),
    });
    const data = (await res.json().catch(() => null)) as { ok: boolean } | null;
    if (!data?.ok) throw new Error("telegram sendMessage not ok");
    await sql`
      update notifications set status = 'sent', sent_at = now(), attempts = attempts + 1
      where id = ${notificationId}
    `;
  } catch (err) {
    const attempts = n.attempts + 1;
    await sql`
      update notifications
      set attempts = ${attempts}, status = ${attempts >= 5 ? "failed" : "pending"}
      where id = ${notificationId}
    `;
    if (attempts < 5) throw err; // outbox retry with backoff
  }
}

export async function checkDeadlines(env: Env): Promise<void> {
  const sql = createDbClient(env);
  // Claim past-deadline items and record draw jobs in the outbox atomically.
  await sql.begin(async (tx) => {
    const claimed = await tx<{ id: string }[]>`
      update items set status = 'drawing'
      where status = 'open' and ends_at <= now() and (starts_at is null or starts_at <= now())
      returning id
    `;
    for (const { id } of claimed) await enqueueOutbox(tx, { type: "execute_draw", itemId: id });

    // Reconciler: sold_out/drawing items with no draw row and no pending outbox job
    // (e.g. a queue send failed before the outbox existed) get a fresh job.
    const stranded = await tx<{ id: string }[]>`
      select i.id from items i
      where i.status in ('sold_out', 'drawing')
        and not exists (select 1 from draws d where d.item_id = i.id)
        and not exists (
          select 1 from outbox_events o
          where o.status = 'pending' and o.type = 'execute_draw'
            and o.payload->>'itemId' = i.id::text
        )
      limit 100
    `;
    for (const { id } of stranded) await enqueueOutbox(tx, { type: "execute_draw", itemId: id });
  });

  // Watchlist ending-soon / almost-full alerts (deduped per user+item+kind,
  // notification preferences honoured by enqueueNotification). Best-effort:
  // an alert failure must not block deadline draws or outbox dispatch.
  try {
    await processWatchlistAlerts(sql);
  } catch (err) {
    console.error("watchlist alerts failed", err);
  }

  // Expire stale Stars invoices.
  await sql`
    update wallet_topup_requests set status = 'expired'
    where status = 'pending' and method = 'stars' and expires_at is not null and expires_at <= now()
  `;

  await dispatchOutbox(sql, env, 100);
}

// Pure decision logic (unit-tested). reroll_threshold is a required TICKET COUNT.
export type DrawOutcome = "complete" | "reroll" | "refund";

export function decideDrawOutcome(
  item: Pick<ItemRow, "status" | "tickets_sold" | "reroll_threshold">,
): DrawOutcome | null {
  if (item.status === "sold_out") return "complete";
  if (item.status === "drawing") {
    return item.tickets_sold >= item.reroll_threshold ? "reroll" : "refund";
  }
  return null;
}

async function executeDraw(itemId: string, env: Env): Promise<void> {
  const sql = createDbClient(env);
  await sql.begin(async (tx) => {
    const [item] = await tx<ItemRow[]>`select * from items where id = ${itemId} for update`;
    if (!item) return;
    const outcome = decideDrawOutcome(item);
    if (!outcome) return;
    if (outcome === "refund" || item.tickets_sold === 0) {
      await refundItem(tx, item);
      return;
    }
    await drawWinner(tx, item, outcome === "complete" ? "completed" : "rerolled");
  });
  await dispatchOutbox(sql, env).catch((err) => console.error("outbox dispatch", err));
}

async function drawWinner(
  tx: postgres.TransactionSql,
  item: ItemRow,
  resolvedStatus: "completed" | "rerolled",
): Promise<void> {
  // Commit-reveal: seed was generated at item creation and only its hash published.
  // Legacy items (pre-0009, no commitment) get a fresh seed here; transcript.seedHash
  // is then null, marking the weaker guarantee honestly.
  const seed = item.draw_seed_secret ?? generateDrawSeed();
  const seedHash = item.draw_seed_hash ?? null;
  if (seedHash !== null && (await sha256Hex(seed)) !== seedHash) {
    throw new Error(`draw seed does not match published commitment for item ${item.id}`);
  }
  const winningTicketNumber = await selectWinningTicket(seed, item.id, item.tickets_sold);
  const transcript: DrawTranscript = {
    algorithm: "sha256-commit-reveal-rejection-v1",
    itemId: item.id,
    seedHash,
    seed,
    ticketsSold: item.tickets_sold,
    winningTicketNumber,
  };

  const [winningTicket] = await tx<{ user_id: string }[]>`
    select user_id from tickets where item_id = ${item.id} and ticket_number = ${winningTicketNumber}
  `;
  await tx`update items set status = ${resolvedStatus} where id = ${item.id}`;
  await tx`
    insert into draws (item_id, winning_ticket_number, winner_user_id, status, seed, seed_hash, transcript, completed_at)
    values (${item.id}, ${winningTicketNumber}, ${winningTicket?.user_id ?? null}, ${resolvedStatus},
            ${seed}, ${seedHash}, ${tx.json(JSON.parse(JSON.stringify(transcript)))}, now())
    on conflict (item_id) do nothing
  `;
  if (winningTicket) {
    await tx`
      insert into wallet_transactions (user_id, amount_usd, type, reference_id, metadata)
      values (${winningTicket.user_id}, ${Number(item.value_usd)}, 'payout', ${item.id},
              ${tx.json({ winningTicketNumber })})
      on conflict (user_id, type, reference_id) where reference_id is not null
        and type in ('topup_crypto','topup_stars','topup_irr','topup_manual','refund','payout',
                     'referral_bonus','first_charge_bonus','withdrawal_hold','withdrawal_refund')
      do nothing
    `;
    await enqueueNotification(tx, {
      userId: winningTicket.user_id,
      type: "draw_won",
      title: "You won!",
      body: `Your ticket #${winningTicketNumber} won "${item.title}" ($${Number(item.value_usd).toFixed(2)} credited to your wallet).`,
      metadata: { itemId: item.id, winningTicketNumber },
    });
  }
  // Notify other participants of the result.
  const participants = await tx<{ user_id: string }[]>`
    select distinct user_id from tickets
    where item_id = ${item.id} and user_id <> ${winningTicket?.user_id ?? "0"}
    limit 1000
  `;
  for (const p of participants) {
    await enqueueNotification(tx, {
      userId: p.user_id,
      type: resolvedStatus === "rerolled" ? "draw_rerolled" : "draw_completed",
      title: resolvedStatus === "rerolled" ? "Draw completed (reroll pool)" : "Draw completed",
      body: `The draw for "${item.title}" is complete. Winning ticket: #${winningTicketNumber}.`,
      metadata: { itemId: item.id, winningTicketNumber },
    });
  }
}

async function refundItem(tx: postgres.TransactionSql, item: ItemRow): Promise<void> {
  await tx`update items set status = 'refunded' where id = ${item.id}`;
  // Exactly-one refund per buyer (ledger unique index); price is frozen after first sale.
  await tx`
    insert into wallet_transactions (user_id, amount_usd, type, reference_id)
    select user_id, count(*) * ${Number(item.ticket_price_usd)}::numeric, 'refund', ${item.id}
    from tickets where item_id = ${item.id}
    group by user_id
    on conflict (user_id, type, reference_id) where reference_id is not null
      and type in ('topup_crypto','topup_stars','topup_irr','topup_manual','refund','payout',
                   'referral_bonus','first_charge_bonus','withdrawal_hold','withdrawal_refund')
    do nothing
  `;
  const buyers = await tx<{ user_id: string; tickets: string }[]>`
    select user_id, count(*)::text as tickets from tickets where item_id = ${item.id} group by user_id limit 1000
  `;
  for (const b of buyers) {
    await enqueueNotification(tx, {
      userId: b.user_id,
      type: "draw_refunded",
      title: "Tickets refunded",
      body: `"${item.title}" did not reach its required ticket count, so your ${b.tickets} ticket(s) were refunded in full.`,
      metadata: { itemId: item.id },
    });
  }
}

export type { DbClient };

/**
 * Watchlist alerts, run by the reconciler interval (~60s):
 *  - ending_soon: live item ends within the final hour.
 *  - almost_full: tickets_sold >= 90% of reroll_threshold (required ticket
 *    count) but still below it.
 * Each kind fires at most once per user+item ever: watchlist_alerts' primary key
 * is claimed first, and a notification is enqueued only when the claim inserts.
 * Muted users (drawResults preference off) get the in-app record as 'skipped'
 * with no Telegram delivery, and the dedupe slot is still consumed (no spam
 * when they unmute later).
 */
export async function processWatchlistAlerts(sql: DbClient, now: Date = new Date()): Promise<number> {
  const endingSoonCutoff = new Date(now.getTime() + ENDING_SOON_WINDOW_MS);
  const candidates = await sql<
    {
      user_id: string;
      item_id: string;
      title: string;
      status: string;
      is_paused: boolean;
      starts_at: Date | null;
      ends_at: Date;
      tickets_sold: number;
      reroll_threshold: number;
    }[]
  >`
    select w.user_id, i.id as item_id, i.title, i.status, i.is_paused,
           i.starts_at, i.ends_at, i.tickets_sold, i.reroll_threshold
    from watchlist_items w
    join items i on i.id = w.item_id
    where i.status = 'open' and i.is_paused = false
      and (i.starts_at is null or i.starts_at <= ${now})
      and i.ends_at > ${now}
      and (
        i.ends_at <= ${endingSoonCutoff}
        or (i.reroll_threshold > 0
            and i.tickets_sold >= ceil(i.reroll_threshold * ${ALMOST_FULL_THRESHOLD_RATIO})
            and i.tickets_sold < i.reroll_threshold)
      )
    limit 500
    -- cache-bust: now()
  `;
  let sent = 0;
  for (const row of candidates) {
    const kinds = watchlistAlertKinds(
      {
        status: row.status,
        isPaused: row.is_paused,
        startsAt: row.starts_at,
        endsAt: row.ends_at,
        ticketsSold: row.tickets_sold,
        rerollThreshold: row.reroll_threshold,
      },
      now,
    );
    for (const kind of kinds) {
      const claimed = await sql.begin(async (tx) => {
        const [inserted] = await tx<{ user_id: string }[]>`
          insert into watchlist_alerts (user_id, item_id, kind)
          values (${row.user_id}, ${row.item_id}, ${kind})
          on conflict (user_id, item_id, kind) do nothing
          returning user_id
        `;
        if (!inserted) return false;
        const note = watchlistAlertNotification(kind, {
          id: row.item_id,
          title: row.title,
          ticketsSold: row.tickets_sold,
          rerollThreshold: row.reroll_threshold,
        });
        await enqueueNotification(tx, {
          userId: row.user_id,
          type: note.type,
          title: note.title,
          body: note.body,
          metadata: note.metadata,
        });
        return true;
      });
      if (claimed) sent++;
    }
  }
  return sent;
}
