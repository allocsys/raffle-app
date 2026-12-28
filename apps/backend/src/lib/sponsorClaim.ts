// Moving a sponsor profile to the channel owner's other account. Two keys
// are needed: the owner proof (Telegram) to ask, and an Approve tap by the
// account that holds the profile. There is no timeout handover.
import type postgres from "postgres";
import { writeAdminAudit } from "@/lib/audit";
import type { DbClient } from "@/lib/db/client";
import type { SponsorRow } from "@/lib/db/types";
import { sponsorColumns } from "@/lib/db/columns";
import type { Env } from "@/lib/env";
import { RouteError } from "@/lib/errors";
import { effectiveLanguage, notificationText, pickLocalized } from "@/lib/i18n";
import { enqueueNotification } from "@/lib/outbox";
import { sponsorVerificationApiEnabled, verifyChannelAdmin } from "@/lib/sponsorVerify";

export const CLAIM_REQUEST_TTL_MS = 48 * 60 * 60 * 1000;

/** Telegram proof that userId OWNS the channel; returns the channel id. */
async function proveOwner(env: Env, channel: string, userId: number): Promise<number | null> {
  // Ownership can only be proven through Telegram, so there is no fallback.
  const proof = sponsorVerificationApiEnabled(env)
    ? await verifyChannelAdmin({
        botToken: env.BOT_TOKEN,
        channelUsername: channel,
        requesterTelegramId: userId,
      })
    : null;
  if (!proof?.botVerified) {
    throw new RouteError(403, "channel_proof_required", undefined, {
      reason: proof?.reason ?? "verification_api_disabled",
    });
  }
  if (!proof.requesterIsOwner) throw new RouteError(403, "channel_not_owner");
  return proof.channelId;
}

const blocked = (reason: string) =>
  new RouteError(409, "channel_move_blocked", undefined, { reason });

/**
 * Locks both accounts and returns the profile holding the channel, after
 * checking it may move to toUserId. Used both to ask and to approve.
 */
async function lockMovable(
  tx: postgres.TransactionSql,
  channel: string,
  channelId: number | null,
  toUserId: number,
): Promise<{ old: SponsorRow; own: SponsorRow | null }> {
  const findHolder = () => tx<SponsorRow[]>`
    select ${sponsorColumns(tx)} from sponsors
    where lower(channel_username) = lower(${channel})
      and user_id <> ${toUserId}
      and (status in ('verified', 'banned')
        or (status = 'pending' and bot_verified_at is not null))
  `;
  const [peek] = await findHolder();
  if (!peek) throw new RouteError(404, "sponsor_not_found");
  const oldUserId = Number(peek.user_id);
  // Lock order: user rows first (money invariant), lowest id first.
  const users = await tx<{ banned_at: Date | null }[]>`
    select banned_at from users where telegram_id in (${oldUserId}, ${toUserId})
    order by telegram_id for update
  `;
  await tx`select id from sponsors where user_id in (${oldUserId}, ${toUserId}) for update`;
  const [old] = await findHolder();
  if (!old || Number(old.user_id) !== oldUserId) throw new RouteError(409, "conflict");
  if (old.status === "banned" || users.some((u) => u.banned_at)) throw blocked("banned");
  // The username may now point at a different channel than the one approved.
  if (old.channel_id != null && Number(old.channel_id) !== channelId) {
    throw blocked("channel_changed");
  }
  const [busy] = await tx<{ id: string }[]>`
    select id from campaigns
    where sponsor_id = ${old.id}
      and (status in ('awaiting_escrow', 'live')
        or escrow_status in ('pending_review', 'locked', 'held')
        or settlement_status = 'held')
    limit 1
  `;
  if (busy) throw blocked("active_campaign");

  // The new account may hold an unused application of its own.
  const [own] = await tx<SponsorRow[]>`
    select ${sponsorColumns(tx)} from sponsors where user_id = ${toUserId}
  `;
  if (own) {
    if (own.status === "banned") throw new RouteError(403, "sponsor_banned");
    const [history] = await tx<{ id: string }[]>`
      select id from campaigns where sponsor_id = ${own.id} limit 1
    `;
    if (own.status === "verified" || history) {
      throw new RouteError(409, "sponsor_already_applied");
    }
  }
  return { old, own: own ?? null };
}

/**
 * Records the request and sends the holding account an Approve / Decline
 * message. Asking again while one is pending re-sends the message.
 */
export async function requestChannelMove(
  sql: DbClient,
  env: Env,
  input: { channel: string; toUserId: number; toUsername?: string },
): Promise<{ expiresAt: Date }> {
  const channelId = await proveOwner(env, input.channel, input.toUserId);
  return sql.begin(async (tx) => {
    const { old } = await lockMovable(tx, input.channel, channelId, input.toUserId);
    const fromUserId = Number(old.user_id);
    await tx`
      update sponsor_claim_requests set status = 'cancelled', decided_at = now()
      where sponsor_id = ${old.id} and status = 'pending'
        and (expires_at <= now() or to_user_id <> ${input.toUserId}
          or from_user_id <> ${fromUserId})
    `;
    let [request] = await tx<{ id: string; expires_at: Date }[]>`
      select id, expires_at from sponsor_claim_requests
      where sponsor_id = ${old.id} and status = 'pending'
    `;
    if (!request) {
      [request] = await tx<{ id: string; expires_at: Date }[]>`
        insert into sponsor_claim_requests (sponsor_id, from_user_id, to_user_id, expires_at)
        values (${old.id}, ${fromUserId}, ${input.toUserId},
                ${new Date(Date.now() + CLAIM_REQUEST_TTL_MS)})
        returning id, expires_at
      `;
    }
    if (!request) throw new RouteError(500, "internal_error");
    const [holder] = await tx<{ language: string | null }[]>`
      select language from users where telegram_id = ${fromUserId}
    `;
    const buttons = pickLocalized(
      notificationText("sponsor_claim_buttons", {}),
      effectiveLanguage(holder?.language),
    );
    await enqueueNotification(tx, {
      userId: fromUserId,
      type: "sponsor_claim_request",
      text: notificationText("sponsor_claim_request", {
        channel: old.channel_username,
        requester: input.toUsername ? `@${input.toUsername}` : `ID ${input.toUserId}`,
      }),
      metadata: {
        claimRequestId: request.id,
        approveLabel: buttons.title,
        declineLabel: buttons.body,
      },
    });
    return { expiresAt: request.expires_at };
  });
}

export type ClaimDecision = "approved" | "declined" | "gone" | "blocked";

/**
 * The holding account's answer. Approval re-runs every check, including
 * that the requester still owns the channel.
 */
export async function decideChannelMove(
  sql: DbClient,
  env: Env,
  input: { requestId: string; userId: number; approve: boolean },
): Promise<ClaimDecision> {
  const [request] = await sql<{ to_user_id: string; channel: string }[]>`
    select r.to_user_id, s.channel_username as channel
    from sponsor_claim_requests r join sponsors s on s.id = r.sponsor_id
    where r.id = ${input.requestId} and r.from_user_id = ${input.userId}
      and r.status = 'pending' and r.expires_at > now()
  `;
  if (!request) return "gone";
  const toUserId = Number(request.to_user_id);
  const channel = request.channel;
  const claimPending = async (tx: postgres.TransactionSql, status: "approved" | "declined") => {
    const claimed = await tx`
      update sponsor_claim_requests set status = ${status}, decided_at = now()
      where id = ${input.requestId} and status = 'pending'
    `;
    return claimed.count > 0;
  };
  const tellRequester = (tx: postgres.TransactionSql, approved: boolean) =>
    enqueueNotification(tx, {
      userId: toUserId,
      type: "sponsor_claim_decided",
      text: notificationText("sponsor_claim_decided", { channel, approved }),
    });

  if (!input.approve) {
    return sql.begin(async (tx): Promise<ClaimDecision> => {
      if (!(await claimPending(tx, "declined"))) return "gone";
      await tellRequester(tx, false);
      return "declined";
    });
  }
  try {
    const channelId = await proveOwner(env, channel, toUserId);
    return await sql.begin(async (tx): Promise<ClaimDecision> => {
      const { old, own } = await lockMovable(tx, channel, channelId, toUserId);
      if (Number(old.user_id) !== input.userId || !(await claimPending(tx, "approved"))) {
        return "gone";
      }
      if (own) await tx`delete from sponsors where id = ${own.id}`;
      await tx`
        update sponsors set user_id = ${toUserId}, channel_id = ${channelId},
          bot_verified_at = now(), reverify_required = false,
          verification_code = null, verification_code_expires_at = null,
          updated_at = now()
        where id = ${old.id}
      `;
      await writeAdminAudit(tx, {
        adminId: null,
        actorType: "system",
        actorName: `user:${input.userId}`,
        action: "sponsor.channel_moved",
        entityType: "sponsor",
        entityId: old.id,
        metadata: { fromUserId: input.userId, toUserId, channel },
      });
      await tellRequester(tx, true);
      return "approved";
    });
  } catch (err) {
    // The request stays pending: the holder can tap again once it is fixed.
    if (err instanceof RouteError) return "blocked";
    throw err;
  }
}
