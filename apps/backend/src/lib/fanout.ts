import type postgres from "postgres";
import type { DbClient } from "@/lib/db/client";
import { ENDING_SOON_WINDOW_MS, type WatchlistAlertKind } from "@/lib/gapfill";
import { notificationCategory } from "@/lib/notificationPrefs";
import { priorityForMessage } from "@/lib/outbox";
import { notificationExpiresAt } from "@/lib/notificationStaleness";
import {
  LANGUAGES,
  LANGUAGE_CODES,
  notificationText,
  type Language,
  type LocalizedNotification,
  type RefundText,
} from "@/lib/i18n";

// Persian digit glyphs for counts spliced in SQL (fa recipients). Amounts
// and counts are exact; only digit glyphs change.
const LATIN_DIGITS = "0123456789";

type Fragment = ReturnType<Sql>;

/** CASE over users.language; unset or unknown values get English. */
function byLanguage(tx: Sql, value: (language: Language) => Fragment) {
  return LANGUAGE_CODES.filter((l) => l !== "en").reduce<Fragment>(
    (rest, l) => tx`case when u.language = ${l} then ${value(l)} else ${rest} end`,
    value("en"),
  );
}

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
 * E3 audience: ticket holders UNION watchers (a holder who also watches
 * gets one copy), or watchers with no ticket (refund result copy differs
 * for buyers). Pure SQL fragment builder, exported for tests/review.
 */
export type DrawAudience = "holders_and_watchers" | "watchers_without_ticket";

export function drawAudienceSql(tx: Sql, audience: DrawAudience, itemId: string) {
  return audience === "holders_and_watchers"
    ? tx`select user_id from tickets where item_id = ${itemId}
         union
         select user_id from watchlist_items where item_id = ${itemId}`
    : tx`select w.user_id from watchlist_items w
         where w.item_id = ${itemId}
           and not exists (
             select 1 from tickets t
             where t.item_id = w.item_id and t.user_id = w.user_id
           )`;
}

/**
 * Notify a draw audience (E3). Exactly-once per user+item+type: the chunk
 * anti-joins existing notifications with the same metadata itemId, so a
 * replayed draw/start job never re-pushes (outbox dedupe key
 * send_notification:{notificationId} still collapses live delivery jobs).
 * Preferences/language/outbox lane identical to the other fan-outs:
 * draw_* types are the drawResults category, muted = 'skipped', no job.
 * Returns how many notification records were created (pending + skipped).
 */
export async function fanOutDrawAudienceNotifications(
  tx: Sql,
  input: DrawFanoutInput & { audience: DrawAudience },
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
      with audience as (${drawAudienceSql(tx, input.audience, input.itemId)}), chunk as (
        select user_id from audience
        where user_id <> ${input.excludeUserId}::bigint
          and (${lastUserId}::bigint is null or user_id > ${lastUserId}::bigint)
          and not exists (
            select 1 from notifications n
            where n.user_id = audience.user_id
              and n.type = ${input.type}
              and n.metadata->>'itemId' = ${input.itemId}::text
          )
        order by user_id asc
        limit ${chunkSize}
      ), inserted as (
        insert into notifications (user_id, type, title, body, metadata, status, expires_at)
        select c.user_id, ${input.type},
               ${byLanguage(tx, (l) => tx`${input.text[l].title}::text`)},
               ${byLanguage(tx, (l) => tx`${input.text[l].body}::text`)},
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

/**
 * Notify every distinct non-winner participant AND watcher of a resolved
 * draw (E3: watchers without a ticket get the result too; the winner is
 * excluded, they get draw_won).
 */
export async function fanOutDrawResultNotifications(
  tx: Sql,
  input: DrawFanoutInput,
): Promise<number> {
  return fanOutDrawAudienceNotifications(tx, { ...input, audience: "holders_and_watchers" });
}

/** E3 draw-start push to ticket holders and watchers (type draw_starting). */
export async function fanOutDrawStartNotifications(
  tx: Sql,
  input: Omit<DrawFanoutInput, "excludeUserId" | "type">,
): Promise<number> {
  return fanOutDrawAudienceNotifications(tx, {
    ...input,
    excludeUserId: "0",
    type: "draw_starting",
    audience: "holders_and_watchers",
  });
}

export interface RefundFanoutInput {
  itemId: string;
  /** Body is bodyPrefix + buyer's ticket count + bodySuffix, per buyer
   *  and per recipient language (fa count in Persian digits). */
  text: Record<Language, RefundText>;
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
               ${byLanguage(tx, (l) => tx`${input.text[l].title}::text`)},
               ${byLanguage(
                 tx,
                 (l) => tx`${input.text[l].bodyPrefix}::text
                   || translate(c.tickets::text, ${LATIN_DIGITS}, ${LANGUAGES[l].digits})
                   || ${input.text[l].bodySuffix}::text`,
               )},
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
    // Templates rendered with placeholders; SQL fills them per row.
    const watchlist =
      kind === "ending_soon"
        ? notificationText("watchlist_ending_soon", { title: "{title}" })
        : notificationText("watchlist_almost_full", {
            title: "{title}",
            ticketsSold: "{sold}" as unknown as number,
            rerollThreshold: "{needed}" as unknown as number,
          });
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
                   ${byLanguage(tx, (l) => tx`${watchlist[l].title}::text`)},
                   ${byLanguage(tx, (l) =>
                     // {title} is replaced last so an item title can't inject placeholders.
                     kind === "ending_soon"
                       ? tx`replace(${watchlist[l].body}::text, '{title}', c.title)`
                       : tx`replace(replace(replace(${watchlist[l].body}::text,
                           '{sold}', translate(c.tickets_sold::text, ${LATIN_DIGITS}, ${LANGUAGES[l].digits})),
                           '{needed}', translate(c.reroll_threshold::text, ${LATIN_DIGITS}, ${LANGUAGES[l].digits})),
                           '{title}', c.title)`,
                   )},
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
