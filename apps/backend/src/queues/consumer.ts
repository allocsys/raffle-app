import { notificationText, refundNotificationText } from "@/lib/i18n";
import type postgres from "postgres";
import { logger, reportError } from "@/lib/logger";
import type { Env, DrawQueueMessage } from "@/lib/env";
import { createDbClient, type DbClient } from "@/lib/db/client";
import type { ItemRow, WalletTopupRequestRow } from "@/lib/db/types";
import { columnList, ITEM_COLUMNS_WITH_SECRET, topupColumns } from "@/lib/db/columns";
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
  enqueueOutboxMany,
  loadNotificationPreferences,
} from "@/lib/outbox";
import { shouldDeliver } from "@/lib/notificationPrefs";
import { isStaleNotification, isWatchlistAlertStale } from "@/lib/notificationStaleness";
import {
  TelegramDeliveryError,
  classifyTelegramError,
  telegramFetch,
  telegramPacer,
} from "@/lib/telegramDelivery";
import { clawbackReferralTierBonuses } from "@/lib/draw/referralClawback";
import { invalidateWinnersCache } from "@/lib/displayCache";
import { RETENTION_INTERVAL_MS, runRetention } from "@/lib/retention";
import { expireStaleEscrowCampaigns, settleCampaignForItem } from "@/lib/campaigns";
import {
  channelPostButtonText,
  channelPostStoppedText,
  enqueueChannelPostEvent,
  normalizeLanguage,
  recordChannelPostOptOutsForSponsor,
  recordPlatformChannelToggle,
  scanChannelPostCandidates,
} from "./channelPosts";
import {
  fanOutDrawAudienceNotifications,
  fanOutDrawResultNotifications,
  fanOutDrawStartNotifications,
  fanOutRefundNotifications,
  fanOutWatchlistAlerts,
} from "@/lib/fanout";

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
// Terminally-failed draw jobs tolerated per item before the reconciler stops
// re-enqueueing and alerts instead (item 7 cap; see checkDeadlines).
export const MAX_STRANDED_DRAW_REENQUEUES = 3;

async function pollPaymentConfirmation(topupRequestId: string, env: Env): Promise<void> {
  const sql = createDbClient(env);
  // Increment-and-enqueue in ONE transaction with a status guard: the row lock
  // serializes concurrent poll jobs for the same top-up, poll_attempts only
  // moves while still pending+stars, and the next poll (dedupe key carries the
  // new generation) commits or rolls back with the increment — no branching
  // chains, no increment without a successor, no successor without increment.
  await sql.begin(async (tx) => {
    const [request] = await tx<WalletTopupRequestRow[]>`
      select ${topupColumns(tx)} from wallet_topup_requests where id = ${topupRequestId} for update
    `;
    if (!request || request.status !== "pending") return;
    // Manual top-ups wait for an admin, never for polling.
    if (request.method !== "stars") return;

    const expired =
      (request.expires_at && new Date(request.expires_at).getTime() <= Date.now()) ||
      request.poll_attempts >= MAX_POLL_ATTEMPTS;
    if (expired) {
      await tx`
        update wallet_topup_requests set status = 'expired'
        where id = ${topupRequestId} and status = 'pending'
      `;
      return;
    }
    const [updated] = await tx<{ poll_attempts: number }[]>`
      update wallet_topup_requests set poll_attempts = poll_attempts + 1
      where id = ${topupRequestId} and status = 'pending' and method = 'stars'
      returning poll_attempts
    `;
    if (!updated) return;
    // Delayed, bounded re-check (5 min apart, max MAX_POLL_ATTEMPTS). Confirmation itself
    // arrives via the successful_payment webhook; this only drives expiry.
    await enqueueOutbox(
      tx,
      { type: "poll_payment_confirmation", topupRequestId, pollAttempt: updated.poll_attempts },
      300,
    );
  });
}

const MAX_NOTIFICATION_ATTEMPTS = 5;
// A 'sending' row older than this is a crashed attempt and may be reclaimed;
// a fresher one means another worker is mid-send (fetch timeout is 10s).
const NOTIFICATION_SENDING_STALE_MS = 2 * 60_000;

async function sendNotification(notificationId: string, env: Env): Promise<void> {
  const sql = createDbClient(env);
  const [n] = await sql<
    {
      user_id: string;
      type: string;
      title: string;
      body: string;
      status: string;
      attempts: number;
      metadata: Record<string, unknown>;
      created_at: Date;
      expires_at: Date | null;
    }[]
  >`
    select user_id, type, title, body, status, attempts, metadata, created_at, expires_at
    from notifications where id = ${notificationId}
  `;
  if (!n || n.status === "sent" || n.status === "skipped" || n.status === "failed") return;
  // Claim pending -> sending BEFORE the Telegram call: a duplicate or
  // concurrent delivery job loses this update and must not resend. A stale
  // 'sending' (crash mid-send) is reclaimable; a fresh one reschedules via
  // the rate-limit path (no attempt burned) until it resolves or goes stale.
  const claimed = await sql`
    update notifications set status = 'sending', sending_since = now()
    where id = ${notificationId}
      and (status = 'pending'
           or (status = 'sending'
               and (sending_since is null
                    or sending_since < now() - make_interval(secs => ${NOTIFICATION_SENDING_STALE_MS / 1000}))))
  `;
  if (claimed.count === 0) {
    const [current] = await sql<{ status: string }[]>`
      select status from notifications where id = ${notificationId}
    `;
    if (!current || current.status !== "sending") return; // sent/skipped/failed meanwhile
    throw new TelegramDeliveryError({
      kind: "rate_limited",
      status: null,
      retryAfterSeconds: 30,
      message: "notification already sending",
    });
  }
  // E7 channel posts go to the channel, not the user: prefs/per-type
  // staleness don't apply; only the post's own expiry is honoured.
  const isChannelPost = n.type === "channel_post";
  if (isChannelPost && n.expires_at && new Date(n.expires_at).getTime() <= Date.now()) {
    await sql`
      update notifications set status = 'skipped', sending_since = null
      where id = ${notificationId} and status = 'sending'
    `;
    logger.warn("channel_post_expired_skipped", { notificationId });
    return;
  }
  // Re-check preferences at delivery time, under our claim (user may have
  // muted since enqueue; checking before claiming could skip a row another
  // worker is mid-send on).
  const prefs = await loadNotificationPreferences(sql, n.user_id);
  if (!isChannelPost && !shouldDeliver(n.type, prefs)) {
    await sql`
      update notifications set status = 'skipped', sending_since = null
      where id = ${notificationId} and status = 'sending'
    `;
    return;
  }
  // Item 24 staleness: never deliver late. Expired by per-type TTL, or a
  // watchlist alert whose item has ended/resolved/been paused meanwhile,
  // is marked 'skipped' (in-app record kept) with no Telegram call.
  if (!isChannelPost && (await isDeliveryStale(sql, n))) {
    await sql`
      update notifications set status = 'skipped', sending_since = null
      where id = ${notificationId} and status = 'sending'
    `;
    logger.warn("notification_stale_skipped", { notificationId, type: n.type });
    return;
  }
  try {
    const channelId = isChannelPost ? (n.metadata.channelId as string | number) : n.user_id;
    await telegramPacer.acquire(String(channelId));
    const res = await telegramFetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: channelId,
        text: `${n.title}\n${n.body}`,
        ...(isChannelPost ? channelPostKeyboard(n.metadata) : claimKeyboard(n.type, n.metadata)),
      }),
    });
    const data = (await res.json().catch(() => null)) as {
      ok: boolean;
      error_code?: number;
      description?: string;
      parameters?: { retry_after?: number };
    } | null;
    if (!data?.ok) {
      throw new TelegramDeliveryError(
        classifyTelegramError(
          data ?? { status: res.status, description: "telegram sendMessage not ok" },
        ),
      );
    }
    await sql`
      update notifications
      set status = 'sent', sent_at = now(), attempts = attempts + 1, sending_since = null
      where id = ${notificationId} and status = 'sending'
    `;
  } catch (err) {
    const classified =
      err instanceof TelegramDeliveryError
        ? err
        : new TelegramDeliveryError(classifyTelegramError(err));
    if (classified.kind === "rate_limited") {
      // Honor retry_after; attempts unchanged here and in the outbox.
      await sql`
        update notifications set status = 'pending', sending_since = null
        where id = ${notificationId} and status = 'sending'
      `;
      throw classified;
    }
    if (classified.kind === "terminal") {
      // 400/403: chat gone or bot blocked. Notification failed, outbox job
      // completes (return, no throw) — never retried.
      await sql`
        update notifications
        set status = 'failed', attempts = attempts + 1, sending_since = null
        where id = ${notificationId} and status = 'sending'
      `;
      logger.error("notification_delivery_terminal", {
        notificationId,
        reason: classified.message,
      });
      // E7: terminal channel-post failure (bot removed/demoted) stops
      // future posts + tells the sponsor. Best-effort.
      if (isChannelPost) {
        try {
          await stopChannelPostsAfterTerminal(sql, n.metadata);
        } catch (stopErr) {
          logger.error("channel_post_stop_failed", { notificationId, err: stopErr });
        }
      }
      return;
    }
    const attempts = n.attempts + 1;
    await sql`
      update notifications
      set attempts = ${attempts}, sending_since = null,
          status = ${attempts >= MAX_NOTIFICATION_ATTEMPTS ? "failed" : "pending"}
      where id = ${notificationId} and status = 'sending'
    `;
    if (attempts < MAX_NOTIFICATION_ATTEMPTS) throw classified; // outbox retry with backoff
  }
}

/** Approve / Decline buttons for a channel move request (bot.ts handles the tap). */
function claimKeyboard(type: string, metadata: Record<string, unknown>) {
  if (type !== "sponsor_claim_request") return {};
  const id = String(metadata.claimRequestId);
  return {
    reply_markup: {
      inline_keyboard: [
        [
          { text: String(metadata.approveLabel), callback_data: `claim:a:${id}` },
          { text: String(metadata.declineLabel), callback_data: `claim:d:${id}` },
        ],
      ],
    },
  };
}

/** Deep-link button for E7 channel posts. */
function channelPostKeyboard(metadata: Record<string, unknown>) {
  const deepLink = typeof metadata.deepLink === "string" ? metadata.deepLink : null;
  if (!deepLink) return {};
  return {
    reply_markup: {
      inline_keyboard: [
        [{ text: channelPostButtonText(normalizeLanguage(metadata.language)), url: deepLink }],
      ],
    },
  };
}

/** E7 bot-removed: opt out sponsor's campaigns + notify sponsor (direct
 *  insert + send_notification job; no lib i18n key — waley: verify
 *  shouldDeliver default for unknown type). Platform: disable toggle. */
async function stopChannelPostsAfterTerminal(
  sql: DbClient,
  metadata: Record<string, unknown>,
): Promise<void> {
  await sql.begin(async (tx) => {
    if (metadata.platform === true) {
      await recordPlatformChannelToggle(tx, false);
      logger.error("platform_channel_posts_disabled_bot_removed", {});
      return;
    }
    const sponsorId = String(metadata.sponsorId ?? "");
    const sponsorUserId = String(metadata.sponsorUserId ?? "");
    if (!sponsorId || !sponsorUserId) return;
    await recordChannelPostOptOutsForSponsor(tx, {
      sponsorId,
      sponsorUserId,
      reason: "bot_removed",
    });
    const text = channelPostStoppedText(normalizeLanguage(metadata.language));
    const [notice] = await tx<{ id: string }[]>`
      insert into notifications (user_id, type, title, body, status, metadata)
      values (${sponsorUserId}, 'channel_post_stopped', ${text.title}, ${text.body},
              'pending', ${tx.json({ campaignId: metadata.campaignId ?? null, sponsorId })})
      returning id
    `;
    if (notice) await enqueueOutbox(tx, { type: "send_notification", notificationId: notice.id });
  });
}

/**
 * Item 24 delivery staleness check (see lib/notificationStaleness.ts).
 * Watchlist alerts additionally verify the item's live state.
 */
async function isDeliveryStale(
  sql: DbClient,
  n: {
    type: string;
    metadata: Record<string, unknown>;
    created_at: Date;
    expires_at: Date | null;
  },
): Promise<boolean> {
  const now = new Date();
  if (isStaleNotification({ type: n.type, createdAt: n.created_at, expiresAt: n.expires_at }, now))
    return true;
  if (!n.type.startsWith("watchlist_")) return false;
  const itemId = typeof n.metadata?.itemId === "string" ? n.metadata.itemId : null;
  if (!itemId) return true;
  const [item] = await sql<
    {
      status: string;
      is_paused: boolean;
      ends_at: Date;
      tickets_sold: number;
      reroll_threshold: number;
    }[]
  >`
    select status, is_paused, ends_at, tickets_sold, reroll_threshold
    from items where id = ${itemId}
  `;
  return isWatchlistAlertStale(
    n.type,
    item
      ? {
          status: item.status,
          isPaused: item.is_paused,
          endsAt: item.ends_at,
          ticketsSold: item.tickets_sold,
          rerollThreshold: item.reroll_threshold,
        }
      : null,
    now,
  );
}

/**
 * Paused-item deadline semantics (item 24, audited + confirmed): pausing
 * halts ticket sales (409 item_paused), feed visibility, and watchlist
 * alerts, but does NOT stop or extend the deadline. When ends_at passes
 * an open item is claimed for draw/refund whether or not it is paused --
 * buyers are never stranded by a forgotten pause. Admin "end now"
 * likewise works paused-or-not and clears the pause. is_paused is
 * therefore deliberately absent from the claim predicate.
 */
export function deadlineClaimable(
  item: { status: string; ends_at: Date | string; starts_at: Date | string | null },
  now: Date = new Date(),
): boolean {
  if (item.status !== "open") return false;
  if (new Date(item.ends_at).getTime() > now.getTime()) return false;
  if (item.starts_at && new Date(item.starts_at).getTime() > now.getTime()) return false;
  return true;
}

/** Claim past-deadline open items (paused included) into 'drawing' and
 *  record their draw jobs. Returns claimed item ids. */
export async function claimPastDeadlineItems(tx: postgres.TransactionSql): Promise<string[]> {
  const claimed = await tx<{ id: string }[]>`
    update items set status = 'drawing'
    where status = 'open' and ends_at <= now() and (starts_at is null or starts_at <= now())
    returning id
  `;
  await enqueueOutboxMany(
    tx,
    claimed.map(({ id }) => ({ message: { type: "execute_draw" as const, itemId: id } })),
  );
  return claimed.map((r) => r.id);
}

export async function checkDeadlines(env: Env): Promise<void> {
  const sql = createDbClient(env);
  // Claim past-deadline items and record draw jobs in the outbox atomically.
  await sql.begin(async (tx) => {
    await claimPastDeadlineItems(tx);
    // Raffle Hub scenario 3: unfunded approved campaigns expire (72h).
    await expireStaleEscrowCampaigns(tx);

    // Reconciler: sold_out/drawing items with no draw row and no live outbox
    // job (pending OR processing; dedupe key makes a duplicate enqueue a
    // no-op anyway) get a fresh job — but capped: an item whose draw job has
    // already terminally failed MAX_STRANDED_DRAW_REENQUEUES times is NOT
    // re-enqueued forever. It stays sold_out/drawing, an alert is logged each
    // tick, and an admin can requeue the failed job from the DLQ endpoint
    // (POST /api/admin/outbox/:id/requeue) once the cause is fixed.
    const stranded = await tx<{ id: string; failed_draws: string }[]>`
      select i.id,
             (select count(*) from outbox_events f
              where f.status = 'failed' and f.type = 'execute_draw'
                and f.payload->>'itemId' = i.id::text) as failed_draws
      from items i
      where i.status in ('sold_out', 'drawing')
        and not exists (select 1 from draws d where d.item_id = i.id)
        and not exists (
          select 1 from outbox_events o
          where o.status in ('pending', 'processing') and o.type = 'execute_draw'
            and o.payload->>'itemId' = i.id::text
        )
      limit 100
    `;
    for (const { id, failed_draws } of stranded) {
      if (Number(failed_draws) >= MAX_STRANDED_DRAW_REENQUEUES) {
        reportError(
          new Error("stranded_draw_cap_reached"),
          {
            msg: "alert_stranded_draw_cap",
            itemId: id,
            failedDrawJobs: Number(failed_draws),
          },
          env,
        );
        continue;
      }
      await enqueueOutbox(tx, { type: "execute_draw", itemId: id });
    }
  });

  // Watchlist ending-soon / almost-full alerts (deduped per user+item+kind,
  // notification preferences honoured by enqueueNotification). Best-effort:
  // an alert failure must not block deadline draws or outbox dispatch.
  try {
    await processWatchlistAlerts(sql);
  } catch (err) {
    reportError(err, { msg: "watchlist_alerts_failed" }, env);
  }

  // E7 backstop scan (live/ending_soon/sold_out); dedupe = idempotent,
  // best-effort like watchlist alerts, never blocks draws.
  try {
    await sql.begin(async (tx) => {
      for (const candidate of await scanChannelPostCandidates(tx)) {
        for (const event of candidate.events) {
          await enqueueChannelPostEvent(
            tx,
            { campaignId: candidate.campaignId, event, botUsername: env.BOT_USERNAME },
            (t, notificationId) => enqueueOutbox(t, { type: "send_notification", notificationId }),
          );
        }
      }
    });
  } catch (err) {
    reportError(err, { msg: "channel_post_scan_failed" }, env);
  }

  // Item 24: expire stale pending notifications in bulk (bounded), so
  // their outbox jobs no-op instead of delivering late. Delivery also
  // re-checks staleness per row (isDeliveryStale) for anything that
  // expires between sweeps.
  await sql`
    update notifications set status = 'skipped'
    where id in (
      select id from notifications
      where status = 'pending' and expires_at is not null and expires_at <= now()
      order by expires_at asc limit 1000
    )
  `;

  // Expire stale Stars invoices.
  await sql`
    update wallet_topup_requests set status = 'expired'
    where status = 'pending' and method = 'stars' and expires_at is not null and expires_at <= now()
  `;

  // Prune persisted rate-limit hits older than any window (item 6; the
  // longest window is the 1h setup limit). Best-effort housekeeping.
  try {
    await sql`delete from rate_limit_hits where hit_at < now() - interval '1 day'`;
  } catch (err) {
    logger.error("rate_limit_hits_prune_failed", { err });
  }

  // Batched retention (item 29), at most hourly per process: sent outbox,
  // read notifications, audit, item_views only -- never money/ledger.
  // Best-effort housekeeping; a failure retries next hour.
  if (Date.now() - lastRetentionAt >= RETENTION_INTERVAL_MS) {
    lastRetentionAt = Date.now();
    try {
      const counts = await runRetention(sql);
      if (Object.values(counts).some((n) => n > 0)) {
        logger.info("retention_complete", { ...counts });
      }
    } catch (err) {
      logger.error("retention_failed", { err });
    }
  }

  await dispatchOutbox(sql, env);
}

// Epoch = first reconciler tick after boot runs retention once (bounded).
let lastRetentionAt = 0;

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
    // Item 10: the pool default statement_timeout is 30s; a draw/refund
    // fan-out statement on a very large item is the one legitimate long
    // statement, so raise it for THIS transaction only (bounded, local).
    // lock_timeout / idle-in-transaction bounds stay at pool defaults.
    await tx`set local statement_timeout = '120s'`;
    const [item] = await tx<
      ItemRow[]
    >`select ${columnList(tx, ITEM_COLUMNS_WITH_SECRET)} from items where id = ${itemId} for update`;
    if (!item) return;
    const outcome = decideDrawOutcome(item);
    if (!outcome) return;
    if (outcome === "refund" || item.tickets_sold === 0) {
      await refundItem(tx, item, env);
      return;
    }
    // E3 draw-start push (holders + watchers) in the draw transaction,
    // before settlement: it commits/rolls back with the draw, is inserted
    // ahead of the result notifications (same draw lane, earlier row), and
    // the fan-out anti-join makes a replayed job a no-op. No winner is
    // named here; the result push follows settlement in drawWinner.
    await fanOutDrawStartNotifications(tx, {
      itemId: item.id,
      text: notificationText("draw_starting", { title: item.title }),
      metadata: { itemId: item.id },
    });
    await drawWinner(tx, item, outcome === "complete" ? "completed" : "rerolled", env);
  });
  // Item 14: a resolved draw changes the winners wall + feed facets.
  invalidateWinnersCache();
  // No recursive dispatch here: the dispatch loop that claimed this job
  // claims until empty/time-budget, so draw notifications enqueued above
  // are delivered in the same tick (and the reconciler is the backstop).
}

async function drawWinner(
  tx: postgres.TransactionSql,
  item: ItemRow,
  resolvedStatus: "completed" | "rerolled",
  env: Env,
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
      values (${winningTicket.user_id}, ${Number(item.value_usd)},
              ${item.campaign_id ? "escrow_payout" : "payout"},
              ${item.campaign_id ?? item.id},
              ${tx.json({ winningTicketNumber, itemId: item.id, campaignId: item.campaign_id })})
      on conflict (user_id, type, reference_id) where reference_id is not null
        and type in ('topup_crypto','topup_stars','topup_irr','topup_manual','refund','payout',
                     'referral_bonus','first_charge_bonus','withdrawal_hold','withdrawal_refund',
                     'escrow_hold','escrow_release','escrow_payout','sponsor_share','listing_fee')
      do nothing
    `;
    await enqueueNotification(tx, {
      userId: winningTicket.user_id,
      type: "draw_won",
      text: notificationText("draw_won", {
        ticketNumber: winningTicketNumber,
        title: item.title,
        valueUsd: Number(item.value_usd),
      }),
      metadata: { itemId: item.id, winningTicketNumber },
    });
  }
  // Notify other participants of the result: set-based, chunked fan-out
  // (item 4) inside this draw transaction — no participant cap, preferences
  // joined in SQL (muted = in-app 'skipped', no outbox job).
  await fanOutDrawResultNotifications(tx, {
    itemId: item.id,
    excludeUserId: winningTicket?.user_id ?? "0",
    type: resolvedStatus === "rerolled" ? "draw_rerolled" : "draw_completed",
    text: notificationText(resolvedStatus === "rerolled" ? "draw_rerolled" : "draw_completed", {
      title: item.title,
      ticketNumber: winningTicketNumber,
    }),
    metadata: { itemId: item.id, winningTicketNumber },
  });
  // Raffle Hub settlement in the same transaction (exactly-once guard in
  // settleCampaignForItem); no-op for platform items.
  await settleCampaignForItem(tx, item, "draw", winningTicket?.user_id ?? null);
  // E7 winner post: after settlement, same tx, savepointed.
  if (item.campaign_id) {
    await enqueueChannelPostEvent(
      tx,
      { campaignId: item.campaign_id, event: "winner", botUsername: env.BOT_USERNAME },
      (t, notificationId) => enqueueOutbox(t, { type: "send_notification", notificationId }),
    );
  }
}

async function refundItem(tx: postgres.TransactionSql, item: ItemRow, env: Env): Promise<void> {
  await tx`update items set status = 'refunded' where id = ${item.id}`;
  // Exactly-one refund per buyer (ledger unique index); actual paid (bundle-safe).
  await tx`
    insert into wallet_transactions (user_id, amount_usd, type, reference_id)
    select user_id, amount, 'refund', ${item.id} from (
      select user_id, -sum(amount_usd) as amount from wallet_transactions
      where type = 'ticket_purchase' and reference_id = ${item.id}
      group by user_id
      union all
      select t.user_id, count(*) * ${Number(item.ticket_price_usd)}::numeric
      from tickets t where t.item_id = ${item.id}
        and not exists (select 1 from wallet_transactions w
          where w.user_id = t.user_id and w.type = 'ticket_purchase'
            and w.reference_id = ${item.id})
      group by t.user_id
    ) refunds
    on conflict (user_id, type, reference_id) where reference_id is not null
      and type in ('topup_crypto','topup_stars','topup_irr','topup_manual','refund','payout',
                   'referral_bonus','first_charge_bonus','withdrawal_hold','withdrawal_refund',
                     'escrow_hold','escrow_release','escrow_payout','sponsor_share','listing_fee')
    do nothing
  `;
  // Set-based, chunked refund fan-out (item 4), same transaction as the
  // refund ledger insert above; per-buyer ticket count is built in SQL.
  await fanOutRefundNotifications(tx, {
    itemId: item.id,
    text: refundNotificationText(item.title),
    metadata: { itemId: item.id },
  });
  // E3: watchers without a ticket get the refund result too (buyer copy
  // above counts their tickets, so watchers get their own text; same
  // draw_refunded type, anti-join dedupe per user+item+type).
  await fanOutDrawAudienceNotifications(tx, {
    itemId: item.id,
    excludeUserId: "0",
    type: "draw_refunded",
    audience: "watchers_without_ticket",
    text: notificationText("draw_refunded_watcher", { title: item.title }),
    metadata: { itemId: item.id },
  });
  await clawbackReferralTierBonuses(tx, item.id);
  await settleCampaignForItem(tx, item, "refund", null);
  // E7 refund post: after refund settlement, same tx, savepointed.
  if (item.campaign_id) {
    await enqueueChannelPostEvent(
      tx,
      { campaignId: item.campaign_id, event: "refund", botUsername: env.BOT_USERNAME },
      (t, notificationId) => enqueueOutbox(t, { type: "send_notification", notificationId }),
    );
  }
}

export type { DbClient };

/**
 * Watchlist alerts, run by the reconciler interval (~60s):
 *  - ending_soon: live item ends within the final hour.
 *  - almost_full: tickets_sold >= 90% of reroll_threshold (required ticket
 *    count) but still below it.
 * Set-based batch claim + notify (item 5, lib/fanout.ts): anti-join against
 * watchlist_alerts, earliest ends_at first, each kind at most once per
 * user+item ever; muted users get the in-app record as 'skipped' with no
 * Telegram delivery and the dedupe slot is still consumed.
 */
export async function processWatchlistAlerts(
  sql: DbClient,
  now: Date = new Date(),
): Promise<number> {
  return fanOutWatchlistAlerts(sql, now);
}
