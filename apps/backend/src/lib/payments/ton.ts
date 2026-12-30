import type postgres from "postgres";
import type { Env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { applyTopupConfirmation } from "@/lib/payments/confirmation";

// TON (native coin only, no jettons) deposits. The receiving address comes from
// env, not the database, so an admin-panel compromise can't redirect funds.

export const TON_QUOTE_TTL_MS = 15 * 60_000;
/** Payments are matched for this long after the request was created. */
const MATCH_WINDOW_MS = 24 * 3600_000;
const NANO = 1_000_000_000;
const RATE_AGREEMENT = 0.03;
const MAX_PAGES = 5;

type Fetch = typeof fetch;

export function tonDeeplink(address: string, amountNano: number, comment: string): string {
  const query = `amount=${amountNano}&text=${encodeURIComponent(comment)}`;
  return `https://app.tonkeeper.com/transfer/${address}?${query}`;
}

async function getJson(url: string, fetchImpl: Fetch, headers?: Record<string, string>) {
  const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

const plausible = (n: unknown) =>
  typeof n === "number" && Number.isFinite(n) && n >= 0.05 && n <= 1000 ? n : null;

let rateCache: { rate: number; at: number } | null = null;
export function resetTonRateCache(): void {
  rateCache = null;
}

/** USD per TON from CoinGecko and TonAPI; null if neither answers or they disagree. */
export async function fetchTonUsdRate(fetchImpl: Fetch = fetch): Promise<number | null> {
  if (rateCache && Date.now() - rateCache.at < 60_000) return rateCache.rate;
  const read = async (url: string, pick: (data: unknown) => unknown) => {
    try {
      return plausible(pick(await getJson(url, fetchImpl)));
    } catch (err) {
      logger.warn("ton_rate_source_failed", { url, err });
      return null;
    }
  };
  const [gecko, tonapi] = await Promise.all([
    read(
      "https://api.coingecko.com/api/v3/simple/price?ids=the-open-network&vs_currencies=usd",
      (d) => (d as { "the-open-network"?: { usd?: unknown } })["the-open-network"]?.usd,
    ),
    read(
      "https://tonapi.io/v2/rates?tokens=ton&currencies=usd",
      (d) => (d as { rates?: { TON?: { prices?: { USD?: unknown } } } }).rates?.TON?.prices?.USD,
    ),
  ]);
  if (gecko !== null && tonapi !== null && Math.abs(gecko - tonapi) / tonapi > RATE_AGREEMENT) {
    logger.warn("ton_rate_disagreement", { gecko, tonapi });
    return null;
  }
  const rate = gecko ?? tonapi;
  if (rate === null) return null;
  // quoted_rate is numeric(10,6).
  rateCache = { rate: Math.round(rate * 1e6) / 1e6, at: Date.now() };
  return rateCache.rate;
}

export interface TonTransfer {
  hash: string;
  utime: number;
  nano: number;
  comment: string;
}

interface ToncenterTx {
  utime: number;
  transaction_id: { lt: string; hash: string };
  in_msg?: { source?: string; value?: string; message?: string };
  out_msgs?: unknown[];
}

/** Incoming transfers with a comment, newest first, back to `since` (unix s). */
export async function fetchIncomingTransfers(
  address: string,
  since: number,
  apiKey: string | undefined,
  fetchImpl: Fetch = fetch,
): Promise<TonTransfer[]> {
  const transfers = new Map<string, TonTransfer>();
  let cursor = "";
  for (let page = 0; page < MAX_PAGES; page++) {
    const data = (await getJson(
      `https://toncenter.com/api/v2/getTransactions?address=${encodeURIComponent(address)}&limit=100${cursor}`,
      fetchImpl,
      apiKey ? { "X-API-Key": apiKey } : undefined,
    )) as { ok?: boolean; result?: ToncenterTx[] };
    if (!data.ok || !Array.isArray(data.result)) throw new Error("toncenter_bad_response");
    for (const tx of data.result) {
      const msg = tx.in_msg;
      // An out message on an incoming transfer means it bounced back.
      if (!msg?.source || !msg.message || tx.out_msgs?.length) continue;
      transfers.set(tx.transaction_id.hash, {
        hash: tx.transaction_id.hash,
        utime: tx.utime,
        nano: Number(msg.value ?? 0),
        comment: msg.message.trim(),
      });
    }
    const last = data.result.at(-1);
    if (data.result.length < 100 || !last || last.utime < since) break;
    cursor = `&lt=${last.transaction_id.lt}&hash=${encodeURIComponent(last.transaction_id.hash)}`;
  }
  return [...transfers.values()];
}

/** Credit matching deposits, then expire quotes nobody paid. */
export async function syncTonDeposits(
  sql: postgres.Sql,
  env: Pick<Env, "TON_DEPOSIT_ADDRESS" | "TONCENTER_API_KEY">,
  fetchImpl: Fetch = fetch,
): Promise<void> {
  const address = env.TON_DEPOSIT_ADDRESS;
  if (!address) return;
  const windowStart = new Date(Date.now() - MATCH_WINDOW_MS);
  // Confirmed requests stay in the match set: a second payment with the same
  // comment is real money and gets its own request below.
  const open = await sql<
    {
      id: string;
      user_id: string;
      status: string;
      provider_ref: string;
      quoted_rate: string;
      expires_at: Date;
    }[]
  >`
    select id, user_id, status, provider_ref, quoted_rate, expires_at from wallet_topup_requests
    where method = 'ton' and status in ('pending', 'expired', 'confirmed')
      and created_at >= ${windowStart}
  `;
  if (open.length === 0) return;
  // Throws on failure, so nothing is expired while the chain can't be read.
  const transfers = await fetchIncomingTransfers(
    address,
    Math.floor(windowStart.getTime() / 1000),
    env.TONCENTER_API_KEY,
    fetchImpl,
  );
  const byComment = new Map(open.map((r) => [r.provider_ref, r]));
  // Oldest first: the first payment for a comment is the one credited.
  for (const transfer of transfers.reverse()) {
    const request = byComment.get(transfer.comment);
    if (!request) continue;
    const onTime = transfer.utime * 1000 <= request.expires_at.getTime();
    // A late payment gets the current rate, so an old quote isn't a free option.
    const rate = onTime ? Number(request.quoted_rate) : await fetchTonUsdRate(fetchImpl);
    if (rate === null) continue;
    const amountUsd = Math.floor((transfer.nano / NANO) * rate * 100 + 1e-7) / 100;
    if (amountUsd < 0.01) continue;
    const chargeId = `ton:${transfer.hash}`;
    const [seen] = await sql`
      select 1 from wallet_topup_requests where provider_charge_id = ${chargeId}
    `;
    if (seen) continue;
    let requestId = request.id;
    if (request.status === "confirmed") {
      const ref = `${request.provider_ref}#${transfer.hash}`;
      await sql`
        insert into wallet_topup_requests
          (user_id, method, status, requested_amount, provider_ref, quoted_rate,
           quoted_amount_usd, expires_at)
        values (${request.user_id}, 'ton', 'pending', ${amountUsd}, ${ref},
                ${rate}, ${amountUsd}, ${request.expires_at})
        on conflict do nothing
      `;
      const [extra] = await sql<{ id: string }[]>`
        select id from wallet_topup_requests where method = 'ton' and provider_ref = ${ref}
      `;
      if (!extra) continue;
      requestId = extra.id;
    }
    const applied = await applyTopupConfirmation(sql, {
      requestId,
      amountUsd,
      providerChargeId: chargeId,
      // Deposit limits read quoted_amount_usd: make it what actually arrived.
      onApplied: async (tx) => {
        await tx`update wallet_topup_requests set quoted_amount_usd = ${amountUsd}
          where id = ${requestId}`;
      },
    });
    if (applied) request.status = "confirmed";
  }
  await sql`
    update wallet_topup_requests set status = 'expired'
    where method = 'ton' and status = 'pending' and expires_at <= now()
  `;
}
