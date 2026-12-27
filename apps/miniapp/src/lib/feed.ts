// Pure feed/odds logic (27 Dec 2026 upgrades) -- kept dependency-free and
// unit-tested so screens stay presentational.
import type { Item } from "@/components/ItemCard";

export type FeedSort = "ending" | "priceAsc" | "priceDesc" | "popular" | "odds";

/** Source filter chip: every raffle, or sponsored (channel) raffles only. */
export type FeedSourceFilter = "all" | "sponsored";

export function isSponsoredItem(item: Pick<Item, "sponsor">): boolean {
  return item.sponsor != null;
}

export function ticketsLeft(item: Pick<Item, "ticketsSold" | "ticketsTotal">): number {
  return Math.max(0, item.ticketsTotal - item.ticketsSold);
}

export function progressPct(item: Pick<Item, "ticketsSold" | "ticketsTotal">): number {
  if (item.ticketsTotal <= 0) return 0;
  return Math.min(100, Math.round((item.ticketsSold / item.ticketsTotal) * 100));
}

/** "Almost full" urgency: >=80% sold or <=10 tickets left (and some left). */
export function isAlmostFull(item: Pick<Item, "ticketsSold" | "ticketsTotal">): boolean {
  const left = ticketsLeft(item);
  return left > 0 && (progressPct(item) >= 80 || left <= 10);
}

/**
 * Win chance for holding `qty` tickets. `pool` is the number of tickets the
 * draw is expected to run over: tickets already sold + the ones being bought
 * (current-pool chance), capped at the listing total.
 */
export function winChancePct(qty: number, ticketsSold: number, ticketsTotal: number): number {
  if (qty <= 0 || ticketsTotal <= 0) return 0;
  const pool = Math.min(ticketsTotal, Math.max(qty, ticketsSold + qty));
  return Math.min(100, (qty / pool) * 100);
}

export function formatPct(pct: number): string {
  if (pct <= 0) return "0%";
  if (pct < 0.1) return "<0.1%";
  if (pct < 10) return `${pct.toFixed(1)}%`;
  return `${Math.round(pct)}%`;
}

export interface CountdownParts {
  days: number;
  hours: number;
  minutes: number;
  seconds: number;
  ended: boolean;
}

export function countdownParts(msRemaining: number): CountdownParts {
  const totalSeconds = Math.max(0, Math.floor(msRemaining / 1000));
  return {
    days: Math.floor(totalSeconds / 86400),
    hours: Math.floor((totalSeconds % 86400) / 3600),
    minutes: Math.floor((totalSeconds % 3600) / 60),
    seconds: totalSeconds % 60,
    ended: msRemaining <= 0,
  };
}

/** Distinct categories present in the data (empty when backend sends none). */
export function feedCategories(items: Item[]): string[] {
  const seen = new Set<string>();
  for (const item of items) {
    const category = item.category?.trim();
    if (category) seen.add(category);
  }
  return [...seen].sort((a, b) => a.localeCompare(b));
}

/**
 * Search + category + source compose (all must match). `source` defaults to
 * "all" so existing callers keep their behaviour.
 */
export function filterFeedItems(
  items: Item[],
  query: string,
  category: string | null,
  source: FeedSourceFilter = "all",
): Item[] {
  const q = query.trim().toLowerCase();
  return items.filter((item) => {
    if (source === "sponsored" && !isSponsoredItem(item)) return false;
    if (category && item.category !== category) return false;
    if (!q) return true;
    return (
      item.title.toLowerCase().includes(q) ||
      (item.description ?? "").toLowerCase().includes(q) ||
      (item.category ?? "").toLowerCase().includes(q) ||
      (item.sponsor?.channelTitle ?? "").toLowerCase().includes(q) ||
      (item.sponsor?.username ?? "").toLowerCase().includes(q.replace(/^@/, ""))
    );
  });
}

export function sortFeedItems(items: Item[], sort: FeedSort): Item[] {
  const sorted = [...items];
  switch (sort) {
    case "priceAsc":
      return sorted.sort((a, b) => a.priceUsd - b.priceUsd);
    case "priceDesc":
      return sorted.sort((b, a) => a.priceUsd - b.priceUsd);
    case "popular":
      return sorted.sort((a, b) => progressPct(b) - progressPct(a) || b.ticketsSold - a.ticketsSold);
    case "odds":
      return sorted.sort((a, b) => a.oddsDenominator - b.oddsDenominator);
    case "ending":
    default:
      return sorted.sort((a, b) => (a.endsAt ?? Infinity) - (b.endsAt ?? Infinity));
  }
}
