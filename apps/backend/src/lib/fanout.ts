import type postgres from "postgres";
import type { DbClient } from "@/lib/db/client";
import { ENDING_SOON_WINDOW_MS, type WatchlistAlertKind } from "@/lib/gapfill";
import { notificationCategory } from "@/lib/notificationPrefs";
import { priorityForMessage } from "@/lib/outbox";
import { notificationExpiresAt } from "@/lib/notificationStaleness";
import type { LocalizedNotification } from "@/lib/i18n";

// Persian digit glyphs for counts spliced in SQL (fa recipients). Amounts
// and counts are exact; only digit glyphs change.
const FA_DIGIT_FROM = "0123456789";
const FA_DIGIT_TO = "۰۱۲۳۴۵۶۷۸۹";

// Set-based notification fan-out (best-practices items 4/5). Replaces the
// per-participant enqueueNotification loops (and their silent 1000-row cap)
// with chunked INSERT..SELECT statements:
//
//  - Preferences are joined in SQL with exactly the semantics of
//    enqueueNotification/shouldDeliver: no preference row means the category
//    default (drawResults/walletActivity on, marketing off); a muted user
//    still gets the in-app record as 'skipped' and NO outbox job.
//  - Deliverable rows get an outbox INSERT..SELECT in the same statement,
//    dedupe key send_notification:{notificationId}, priority lane by type
//    (priorityForMessage) — identical to the single-row path.
//  - Chunks are keyset-bounded (user_id > last, ORDER BY user_id, LIMIT
//    chunkSize) so no single statement materialises an unbounded fan-out,
//    and there is no participant cap: the loop runs until a short chunk.
//    Draw/refund chunks run inside the caller's draw transaction, so the
//    notifications commit or roll back with the draw/refund itself
//    (exactly-once draw semantics unchanged).

type Sql = postgres.Sql | postgres.TransactionSql;

export const FANOUT_CHUNK_SIZE = 5000;

/**
 * SQL boolean for "this notification type is deliverable for the user whose
 * notification_preferences row is aliased `p` (left-joined, may be null)".
 * Mirrors DEFAULT_NOTIFICATION_PREFERENCES + notificationCategory.
 */
/** Exported for the broadcast fan-out (lib/broadcast.ts), same semantics. */
export function deliverableExpr(tx: Sql, type: string) {
  switch (notificationCategory(type)) {
    case "drawResults":
      return tx`coalesce(p.draw_results, true)`;
    case "walletActivity":
      return tx`coalesce(p.wallet_activity, true)`;
    case "marketing":
      return tx`coalesce(p.marketing, false)`;
  }
}

function maxUserId(rows: { user_id: string }[]): string | null {
  let max: bigint | null = null;
  for (const row of rows) {
    const id = BigInt(row.user_id);
    if (max === null || id > max) max = id;
  }
  return max === null ? null : max.toString();
}

export interface DrawFanoutInput {
  itemId: string;
  /** Winner to exclude ("0" when there is none, as before). */
  excludeUserId: string;
  type: string;
  /** en+fa text; each recipient's stored language picks their copy. */
  text: LocalizedNotification;
  metadata: Record<string, unknown>;
  chunkSize?: number;
}

/**
 * Notify every distinct non-winner participant of a resolved draw.
 * Returns how many notification records were created (pending + skipped).
 */
export async function fanOutDrawResultNotifications(
  tx: Sql,
  input: DrawFanoutInput,
): Promise<number> {
  const chunkSize = Math.max(1, input.chunkSize ?? FANOUT_CHUNK_SIZE);
  const priority = priorityForMessage(
    { type: "send_notification", notificationId: "" },
    input.type,
  );
  let lastUserId: string | null = null;
  let total = 0;
  for (;;) {
    const inserted = await tx<{ user_id: string }[]>`
      with chunk as (
        select distinct user_id from tickets
        where item_id = ${input.itemId}
          and user_id <> ${input.excludeUserId}::bigint
          and (${lastUserId}::bigint is null or user_id > ${lastUserId}::bigint)
        order by user_id asc
        limit ${chunkSize}
      ), inserted as (
        insert into notifications (user_id, type, title, body, metadata, status, expires_at)
        select c.user_id, ${input.type},
               case when u.language = 'fa' then ${input.text.fa.title} else ${input.text.en.title} end,
               case when u.language = 'fa' then ${input.text.fa.body} else ${input.text.en.body} end,
               ${tx.json(JSON.parse(JSON.stringify(input.metadata)))},
               case when ${deliverableExpr(tx, input.type)} then 'pending' else 'skipped' end,
               ${notificationExpiresAt(input.type)}
        from chunk c
        left join notification_preferences p on p.user_id = c.user_id
        left join users u on u.telegram_id = c.user_id
        returning id, user_id, status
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
      select user_id from inserted
    `;
    total += inserted.length;
    if (inserted.length < chunkSize) return total;
    lastUserId = maxUserId(inserted);
    if (lastUserId === null) return total;
  }
}

export interface RefundFanoutInput {
  itemId: string;
  /** Body is bodyPrefix + buyer's ticket count + bodySuffix, per buyer
   *  and per recipient language (fa count in Persian digits). */
  text: {
    en: { title: string; bodyPrefix: string; bodySuffix: string };
    fa: { title: string; bodyPrefix: string; bodySuffix: string };
  };
  metadata: Record<string, unknown>;
  chunkSize?: number;
}

/**
 * Notify every buyer of a refunded item (type draw_refunded). Returns how
 * many notification records were created (pending + skipped).
 */
export async function fanOutRefundNotifications(
  tx: Sql,
  input: RefundFanoutInput,
): Promise<number> {
  const chunkSize = Math.max(1, input.chunkSize ?? FANOUT_CHUNK_SIZE);
  const type = "draw_refunded";
  const priority = priorityForMessage({ type: "send_notification", notificationId: "" }, type);
  let lastUserId: string | null = null;
  let total = 0;
  for (;;) {
    const inserted = await tx<{ user_id: string }[]>`
      with chunk as (
        select user_id, count(*) as tickets from tickets
        where item_id = ${input.itemId}
          and (${lastUserId}::bigint is null or user_id > ${lastUserId}::bigint)
        group by user_id
        order by user_id asc
        limit ${chunkSize}
      ), inserted as (
        insert into notifications (user_id, type, title, body, metadata, status, expires_at)
        select c.user_id, ${type},
               case when u.language = 'fa' then ${input.text.fa.title} else ${input.text.en.title} end,
               case when u.language = 'fa'
                 then ${input.text.fa.bodyPrefix}
                      || translate(c.tickets::text, ${FA_DIGIT_FROM}, ${FA_DIGIT_TO})
                      || ${input.text.fa.bodySuffix}
                 else ${input.text.en.bodyPrefix} || c.tickets::text || ${input.text.en.bodySuffix}
               end,
               ${tx.json(JSON.parse(JSON.stringify(input.metadata)))},
               case when ${deliverableExpr(tx, type)} then 'pending' else 'skipped' end,
               ${notificationExpiresAt(type)}
        from chunk c
        left join notification_preferences p on p.user_id = c.user_id
        left join users u on u.telegram_id = c.user_id
        returning id, user_id, status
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
      select user_id from inserted
    `;
    total += inserted.length;
    if (inserted.length < chunkSize) return total;
    lastUserId = maxUserId(inserted);
    if (lastUserId === null) return total;
  }
}

// ------------------------------------------------------------ watchlist (5)

export const WATCHLIST_ALERT_CHUNK_SIZE = 5000;
/**
 * Per-tick bound per kind. Unlike the old silent LIMIT 500 this loses
 * nothing: unclaimed (user,item,kind) rows simply remain for the next
 * reconciler tick — the anti-join below picks up exactly where this stopped,
 * earliest ends_at first.
 */
export const WATCHLIST_ALERT_MAX_CHUNKS_PER_TICK = 10;

const WATCHLIST_KINDS: WatchlistAlertKind[] = ["ending_soon", "almost_full"];

/**
 * Claim + notify watchlist alerts set-based, one kind at a time:
 * candidates are live watchlisted items qualifying for the kind (same
 * thresholds as gapfill.watchlistAlertKinds), anti-joined against
 * watchlist_alerts so already-alerted pairs are never re-scanned as work,
 * ordered by ends_at (most urgent first), batch-claimed with
 * INSERT..SELECT ON CONFLICT DO NOTHING RETURNING, and only claimed rows
 * get a notification + outbox job — in the same transaction, so a kind
 * fires at most once per user+item ever, muted users included (their
 * record is 'skipped', dedupe slot consumed, as before).
 * Returns the number of alerts claimed across both kinds.
 */
export async function fanOutWatchlistAlerts(
  sql: DbClient,
  now: Date = new Date(),
  options: { chunkSize?: number; maxChunksPerKind?: number } = {},
): Promise<number> {
  const chunkSize = Math.max(1, options.chunkSize ?? WATCHLIST_ALERT_CHUNK_SIZE);
  const maxChunks = Math.max(1, options.maxChunksPerKind ?? WATCHLIST_ALERT_MAX_CHUNKS_PER_TICK);
  const endingSoonCutoff = new Date(now.getTime() + ENDING_SOON_WINDOW_MS);
  let claimedTotal = 0;

  for (const kind of WATCHLIST_KINDS) {
    const type = kind === "ending_soon" ? "watchlist_ending_soon" : "watchlist_almost_full";
    const priority = priorityForMessage({ type: "send_notification", notificationId: "" }, type);
    for (let chunk = 0; chunk < maxChunks; chunk++) {
      const result = await sql.begin(async (tx) => {
        const [row] = await tx<{ candidates: string; claimed: string }[]>`
          with candidates as (
            select w.user_id, i.id as item_id, i.title, i.tickets_sold, i.reroll_threshold
            from watchlist_items w
            join items i on i.id = w.item_id
            where i.status = 'open' and i.is_paused = false
              and (i.starts_at is null or i.starts_at <= ${now})
              and i.ends_at > ${now}
              ${
                kind === "ending_soon"
                  ? tx`and i.ends_at <= ${endingSoonCutoff}`
                  : tx`and i.reroll_threshold > 0
                       and i.tickets_sold >= ceil(i.reroll_threshold * 9.0 / 10)
                       and i.tickets_sold < i.reroll_threshold`
              }
              and not exists (
                select 1 from watchlist_alerts a
                where a.user_id = w.user_id and a.item_id = w.item_id and a.kind = ${kind}
              )
            order by i.ends_at asc, i.id asc, w.user_id asc
            limit ${chunkSize}
          ), claimed as (
            insert into watchlist_alerts (user_id, item_id, kind)
            select user_id, item_id, ${kind} from candidates
            on conflict (user_id, item_id, kind) do nothing
            returning user_id, item_id
          ), inserted as (
            insert into notifications (user_id, type, title, body, metadata, status, expires_at)
            select c.user_id, ${type},
                   case when u.language = 'fa'
                     then ${kind === "ending_soon" ? "به‌زودی تمام می‌شود" : "ظرفیت رو به تکمیل است"}
                     else ${kind === "ending_soon" ? "Ending soon" : "Almost full"}
                   end,
                   ${
                     kind === "ending_soon"
                       ? tx`case when u.language = 'fa'
                               then 'قرعه‌کشی «' || c.title || '» در فهرست پیگیری شما کمتر از یک ساعت دیگر تمام می‌شود.'
                               else '"' || c.title || '" on your watchlist ends within the hour.'
                             end`
                       : tx`case when u.language = 'fa'
                               then 'ظرفیت قرعه‌کشی «' || c.title || '» در فهرست پیگیری شما رو به تکمیل است ('
                                    || translate(c.tickets_sold::text, ${FA_DIGIT_FROM}, ${FA_DIGIT_TO})
                                    || ' از '
                                    || translate(c.reroll_threshold::text, ${FA_DIGIT_FROM}, ${FA_DIGIT_TO})
                                    || ' بلیت لازم).'
                               else '"' || c.title || '" on your watchlist is almost full ('
                                    || c.tickets_sold::text || '/' || c.reroll_threshold::text
                                    || ' tickets needed).'
                             end`
                   },
                   ${
                     kind === "ending_soon"
                       ? tx`jsonb_build_object('itemId', c.item_id::text, 'kind', ${kind}::text)`
                       : tx`jsonb_build_object('itemId', c.item_id::text, 'kind', ${kind}::text,
                              'ticketsSold', c.tickets_sold,
                              'rerollThreshold', c.reroll_threshold)`
                   },
                   case when ${deliverableExpr(tx, type)} then 'pending' else 'skipped' end,
                   ${notificationExpiresAt(type, now)}
            from claimed cl
            join candidates c on c.user_id = cl.user_id and c.item_id = cl.item_id
            left join notification_preferences p on p.user_id = c.user_id
            left join users u on u.telegram_id = c.user_id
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
          select (select count(*) from candidates) as candidates,
                 (select count(*) from claimed) as claimed
        `;
        return {
          candidates: Number(row?.candidates ?? 0),
          claimed: Number(row?.claimed ?? 0),
        };
      });
      claimedTotal += result.claimed;
      if (result.candidates < chunkSize) break;
    }
  }
  return claimedTotal;
}
