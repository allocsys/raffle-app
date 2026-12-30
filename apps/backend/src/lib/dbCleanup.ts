// Admin database cleanup, gated by ADMIN_DB_CLEANUP=on. Staging only.
// Admin accounts, platform settings, agent tokens and migrations are never touched.
import type postgres from "postgres";

interface Section {
  label: string;
  description: string;
  tables: string[];
  requires: string[];
}

export const CLEANUP_SECTIONS: Record<string, Section> = {
  listings: {
    label: "Listings and draws",
    description: "Listings, tickets, draws, campaigns, watchlists and views",
    tables: [
      "items",
      "tickets",
      "draws",
      "campaigns",
      "watchlist_items",
      "watchlist_alerts",
      "item_views",
    ],
    // Deleting tickets or campaigns alone would strand money in the ledger.
    requires: ["money"],
  },
  money: {
    label: "Wallets and payments",
    description: "Balances and history, top-ups and withdrawals",
    tables: ["wallet_transactions", "wallet_topup_requests", "withdrawal_requests"],
    requires: [],
  },
  sponsors: {
    label: "Sponsors",
    description: "Sponsor applications and channels",
    tables: ["sponsors", "sponsor_claim_requests"],
    requires: ["listings"],
  },
  kyc: {
    label: "KYC",
    description: "Verification submissions and statuses",
    tables: ["kyc_submissions"],
    requires: [],
  },
  notifications: {
    label: "Notifications and jobs",
    description: "Notifications, broadcasts and the job queue",
    tables: ["notifications", "outbox_events", "admin_broadcasts"],
    requires: [],
  },
  logs: {
    label: "Logs",
    description: "Admin activity log and rate-limit records",
    tables: ["admin_audit_log", "rate_limit_hits"],
    requires: [],
  },
  users: {
    label: "Users",
    description: "Telegram users, referrals and preferences",
    tables: ["users", "referrals", "referral_free_tickets", "notification_preferences"],
    requires: ["money", "listings", "sponsors", "kyc", "notifications"],
  },
};

/** Selected keys plus everything they require; null if any key is unknown. */
export function expandSections(keys: unknown): string[] | null {
  if (!Array.isArray(keys) || keys.length === 0) return null;
  const out = new Set<string>();
  const queue: unknown[] = [...keys];
  while (queue.length) {
    const key = queue.pop();
    if (typeof key !== "string" || !Object.hasOwn(CLEANUP_SECTIONS, key)) return null;
    if (out.has(key)) continue;
    out.add(key);
    queue.push(...CLEANUP_SECTIONS[key]!.requires);
  }
  return [...out];
}

export async function cleanupOverview(sql: postgres.Sql) {
  return Promise.all(
    Object.entries(CLEANUP_SECTIONS).map(async ([key, s]) => {
      let count = 0;
      for (const table of s.tables) {
        const [row] = await sql.unsafe<{ n: number }[]>(
          `select count(*)::int as n from "${table}"`,
        );
        count += row?.n ?? 0;
      }
      return { key, label: s.label, description: s.description, requires: s.requires, count };
    }),
  );
}

export async function runCleanup(sql: postgres.Sql, sections: string[]) {
  const tables = sections.flatMap((k) => CLEANUP_SECTIONS[k]!.tables);
  await sql.begin(async (tx) => {
    // No CASCADE: a missed dependency must fail instead of deleting more.
    await tx.unsafe(`truncate table ${tables.map((t) => `"${t}"`).join(", ")}`);
    if (sections.includes("kyc")) await tx.unsafe(`update users set kyc_status = 'none'`);
  });
}
