import type postgres from "postgres";
import { invalidateSettingsDisplayCache } from "@/lib/displayCache";
import { logger } from "@/lib/logger";

// Automatic toman-per-USDT rate: Wallex (exchange order book) first,
// Nerkhsanj (https://nerkh.jahankhahan.shop) as fallback. Any failure keeps
// the last stored rate.
export const WALLEX_URL = "https://api.wallex.ir/v1/depth?symbol=USDTTMN";
export const NERKHSANJ_URL = "https://nerkh.jahankhahan.shop/data/live.json";

/** A change bigger than this needs both sources to agree. */
export const MAX_JUMP = 0.1;
export const AGREEMENT = 0.02;

type Fetch = typeof fetch;

function plausible(rate: number): number | null {
  return Number.isFinite(rate) && rate >= 10_000 && rate <= 10_000_000 ? Math.round(rate) : null;
}

async function getJson(url: string, fetchImpl: Fetch): Promise<unknown> {
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function fetchWallexRate(fetchImpl: Fetch = fetch): Promise<number | null> {
  try {
    const data = (await getJson(WALLEX_URL, fetchImpl)) as {
      result?: { ask?: { price?: unknown }[]; bid?: { price?: unknown }[] };
    };
    const ask = plausible(Number(data.result?.ask?.[0]?.price));
    const bid = plausible(Number(data.result?.bid?.[0]?.price));
    // Mid price; a one-sided or badly crossed/wide book is not trustworthy.
    if (ask === null || bid === null || Math.abs(ask - bid) / bid > AGREEMENT) return null;
    return Math.round((ask + bid) / 2);
  } catch (err) {
    logger.warn("usd_rate_source_failed", { source: "wallex", err });
    return null;
  }
}

export async function fetchNerkhsanjRate(fetchImpl: Fetch = fetch): Promise<number | null> {
  try {
    const data = (await getJson(NERKHSANJ_URL, fetchImpl)) as { rates?: { tether?: unknown } };
    return plausible(Number(data.rates?.tether));
  } catch (err) {
    logger.warn("usd_rate_source_failed", { source: "nerkhsanj", err });
    return null;
  }
}

const differs = (a: number, b: number) => Math.abs(a - b) / b;

/** The rate to store, or null to keep the current one. */
export async function resolveRate(current: number, fetchImpl: Fetch = fetch) {
  const wallex = await fetchWallexRate(fetchImpl);
  if (wallex !== null && differs(wallex, current) <= MAX_JUMP) {
    return { rate: wallex, source: "wallex" };
  }
  const nerkhsanj = await fetchNerkhsanjRate(fetchImpl);
  if (wallex !== null) {
    // Large move: only accept it when the second source confirms.
    if (nerkhsanj !== null && differs(nerkhsanj, wallex) <= AGREEMENT) {
      return { rate: wallex, source: "wallex" };
    }
  } else if (nerkhsanj !== null && differs(nerkhsanj, current) <= MAX_JUMP) {
    return { rate: nerkhsanj, source: "nerkhsanj" };
  }
  logger.warn("usd_rate_kept", { current, wallex, nerkhsanj });
  return null;
}

export async function syncUsdRate(sql: postgres.Sql, fetchImpl: Fetch = fetch): Promise<void> {
  const [row] = await sql<{ usd_to_toman_rate: string; usd_rate_auto: boolean }[]>`
    select usd_to_toman_rate, usd_rate_auto from platform_settings where id = true
  `;
  if (!row?.usd_rate_auto) return;
  const current = Number(row.usd_to_toman_rate);
  const next = await resolveRate(current, fetchImpl);
  if (!next) return;
  // Guarded so an admin save made while we were fetching wins.
  const updated = await sql`
    update platform_settings
    set usd_to_toman_rate = ${next.rate}, usd_rate_synced_at = now()
    where id = true and usd_rate_auto and usd_to_toman_rate = ${row.usd_to_toman_rate}
  `;
  if (updated.count && next.rate !== current) {
    invalidateSettingsDisplayCache();
    logger.info("usd_rate_updated", { from: current, to: next.rate, source: next.source });
  }
}
