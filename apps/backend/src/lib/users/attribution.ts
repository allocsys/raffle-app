import type { DbClient } from "@/lib/db/client";
import { isAttributionEligible, parseReferralParam } from "@/lib/referral";

export type AttributionResult =
  | { attributed: true }
  | { attributed: false; reason: string };

/**
 * Attribute a new user to a referrer from a startapp/start param (opaque code preferred,
 * legacy ref_<telegramId> accepted). Validates the referrer exists (the old bot flow
 * could FK-violate on a nonexistent ID), rejects self-referral, and only attributes
 * genuinely new users with no prior activity. Bonus is paid later, on the referred
 * user's first confirmed top-up (lib/payments/confirmation.ts).
 */
export async function attributeReferral(
  sql: DbClient,
  referredUserId: number,
  rawParam: unknown,
): Promise<AttributionResult> {
  const parsed = parseReferralParam(rawParam);
  if (!parsed) return { attributed: false, reason: "invalid_referral_code" };

  return sql.begin(async (tx) => {
    const [referrer] =
      parsed.kind === "code"
        ? await tx<{ telegram_id: string }[]>`
            select telegram_id from users where referral_code = ${parsed.code} for share`
        : await tx<{ telegram_id: string }[]>`
            select telegram_id from users where telegram_id = ${parsed.telegramId} for share`;
    if (!referrer) return { attributed: false, reason: "referrer_not_found" };

    const [me] = await tx<{ referred_by: string | null; created_at: Date }[]>`
      select referred_by, created_at from users where telegram_id = ${referredUserId} for update
    `;
    if (!me) return { attributed: false, reason: "user_not_found" };

    const [activity] = await tx<{ count: string }[]>`
      select (
        (select count(*) from wallet_transactions where user_id = ${referredUserId}) +
        (select count(*) from tickets where user_id = ${referredUserId})
      )::text as count
    `;
    const check = isAttributionEligible({
      accountAgeMs: Date.now() - new Date(me.created_at).getTime(),
      alreadyReferred: me.referred_by !== null,
      hasActivity: Number(activity?.count ?? "0") > 0,
      isSelfReferral: referrer.telegram_id === String(referredUserId),
    });
    if (!check.eligible) return { attributed: false, reason: check.reason ?? "not_eligible" };

    const inserted = await tx`
      insert into referrals (referrer_id, referred_id)
      values (${referrer.telegram_id}, ${referredUserId})
      on conflict (referred_id) do nothing
      returning referred_id
    `;
    if (inserted.length === 0) return { attributed: false, reason: "already_attributed" };
    await tx`
      update users set referred_by = ${referrer.telegram_id}
      where telegram_id = ${referredUserId} and referred_by is null
    `;
    return { attributed: true };
  });
}
