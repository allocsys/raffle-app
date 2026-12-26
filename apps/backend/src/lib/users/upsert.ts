import type postgres from "postgres";
import type { TelegramWebAppUser } from "@/lib/telegram/initData";
import { generateReferralCode } from "@/lib/referral";

type Sql = postgres.Sql | postgres.TransactionSql;

// In-isolate cache so authenticated requests don't write on every call. Best-effort only:
// a cold isolate simply upserts again (the SQL is idempotent).
const seen = new Map<string, number>();
const TTL_MS = 5 * 60 * 1000;

/**
 * Ensure a users row exists for an authenticated Telegram user (audit P1: direct/startapp
 * Mini App opens never ran bot /start, so writes hit FK errors). Returns true if this call
 * created the row. Referral attribution is separate (routes/referral.ts) because it must
 * validate the referrer and new-user eligibility.
 */
export async function upsertTelegramUser(
  sql: Sql,
  user: TelegramWebAppUser,
  opts: { force?: boolean } = {},
): Promise<boolean> {
  const key = `${user.id}:${user.username ?? ""}`;
  if (!opts.force && (seen.get(key) ?? 0) > Date.now() - TTL_MS) return false;
  const rows = await sql<{ telegram_id: string; inserted: boolean }[]>`
    insert into users (telegram_id, username, first_name, last_name, language_code, referral_code)
    values (${user.id}, ${user.username ?? null}, ${user.first_name}, ${user.last_name ?? null},
            ${user.language_code ?? null}, ${generateReferralCode()})
    on conflict (telegram_id) do update
      set username = excluded.username,
          first_name = excluded.first_name,
          last_name = excluded.last_name,
          language_code = excluded.language_code,
          referral_code = coalesce(users.referral_code, excluded.referral_code)
    returning telegram_id, (xmax = 0) as inserted
  `;
  seen.set(key, Date.now());
  if (seen.size > 10_000) seen.clear();
  return rows[0]?.inserted ?? false;
}
