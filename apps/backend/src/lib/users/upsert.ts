import type postgres from "postgres";
import type { TelegramWebAppUser } from "@/lib/telegram/initData";
import { generateReferralCode } from "@/lib/referral";
import { effectiveLanguage, seedLanguageFromCode, type Language } from "@/lib/i18n";

type Sql = postgres.Sql | postgres.TransactionSql;

// In-process cache so authenticated requests don't write on every call.
// Best-effort only: a cold process simply upserts again (the SQL is
// idempotent). Item 14 fixes: the cache key covers EVERY profile field the
// upsert writes (id + username + first/last name + language_code) — the old
// id:username key silently skipped name/language changes for the TTL — and
// the bound evicts oldest entries instead of clear()-all at 10k.
const seen = new Map<string, number>();
const TTL_MS = 5 * 60 * 1000;
const MAX_SEEN = 10_000;

export function upsertCacheKey(user: TelegramWebAppUser): string {
  return [
    user.id,
    user.username ?? "",
    user.first_name ?? "",
    user.last_name ?? "",
    user.language_code ?? "",
  ].join("\n");
}

export interface UpsertedUser {
  inserted: boolean;
  kycStatus: string;
  referralCode: string | null;
  /** Effective notification language after seeding (never overwrites explicit). */
  language: Language;
}

/**
 * Ensure a users row exists for an authenticated Telegram user (audit P1: direct/startapp
 * Mini App opens never ran bot /start, so writes hit FK errors). Returns the row's
 * kyc_status/referral_code when this call actually upserted (session exchange reuses
 * them instead of re-selecting), or null when the in-process cache skipped the write.
 * Referral attribution is separate (routes/referral.ts) because it must validate the
 * referrer and new-user eligibility.
 */
export async function upsertTelegramUser(
  sql: Sql,
  user: TelegramWebAppUser,
  opts: { force?: boolean } = {},
): Promise<UpsertedUser | null> {
  const key = upsertCacheKey(user);
  if (!opts.force && (seen.get(key) ?? 0) > Date.now() - TTL_MS) return null;
  // Seed notification language from Telegram language_code ('fa*' -> 'fa')
  // only while unset; an explicit PUT /api/me/language choice
  // (language_explicit) and any already-seeded value are never overwritten.
  const seed = seedLanguageFromCode(user.language_code);
  const rows = await sql<
    {
      telegram_id: string;
      inserted: boolean;
      kyc_status: string;
      referral_code: string | null;
      language: string | null;
    }[]
  >`
    insert into users (telegram_id, username, first_name, last_name, language_code, referral_code, language)
    values (${user.id}, ${user.username ?? null}, ${user.first_name}, ${user.last_name ?? null},
            ${user.language_code ?? null}, ${generateReferralCode()}, ${seed})
    on conflict (telegram_id) do update
      set username = excluded.username,
          first_name = excluded.first_name,
          last_name = excluded.last_name,
          language_code = excluded.language_code,
          referral_code = coalesce(users.referral_code, excluded.referral_code),
          language = case
            when users.language_explicit then users.language
            when users.language is not null then users.language
            else excluded.language
          end
    returning telegram_id, (xmax = 0) as inserted, kyc_status, referral_code, language
  `;
  seen.delete(key);
  seen.set(key, Date.now());
  while (seen.size > MAX_SEEN) {
    const oldest = seen.keys().next().value;
    if (oldest === undefined) break;
    seen.delete(oldest);
  }
  const row = rows[0];
  return row
    ? {
        inserted: row.inserted,
        kycStatus: row.kyc_status,
        referralCode: row.referral_code,
        language: effectiveLanguage(row.language),
      }
    : null;
}
