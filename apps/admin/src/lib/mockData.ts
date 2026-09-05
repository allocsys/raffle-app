// Scaffold-only mock data for the Admin Panel. apps/backend (which would hold the real
// Postgres-backed listings/stats/settings) is not scaffolded yet — see plan.md Tech Stack. Every
// screen here reads/writes this in-memory data so the panel is fully click-through-able without a
// backend, matching the same mock-data approach used throughout apps/miniapp's screens.

export type ListingStatus = "active" | "paused" | "ended";

export interface Listing {
  id: string;
  title: string;
  description: string;
  imageUrl: string | null;
  valueUsd: number;
  marginPct: number; // e.g. 15 for 15%
  ticketPriceUsd: number;
  ticketCount: number; // derived from margin by default, but overridable
  ticketsSold: number;
  status: ListingStatus;
  // Read-only, whole-percent (matches rerollThresholdPct() below) -- see apps/backend's
  // adminItems.ts for the server-side source of truth, this is only a display value here.
  rerollThreshold: number;
  endsAt: string; // ISO
}

// reroll_threshold = ceil(100 / (1 + margin)) — see plan.md Trust & Fairness. Read-only, computed
// from margin, never stored/overridable directly.
export function rerollThresholdPct(marginPct: number): number {
  return Math.ceil(100 / (1 + marginPct / 100));
}

// ticket_count = ceil(item_value × (1 + margin) / $1) — see plan.md Payments — Escrow & Payout Model.
export function deriveTicketCount(valueUsd: number, marginPct: number): number {
  return Math.ceil(valueUsd * (1 + marginPct / 100));
}

// Kept only for MOCK_PLATFORM_STATS below (Overview.tsx's stat cards -- not yet wired to real
// data, out of scope for the listings-CRUD work that replaced MOCK_LISTINGS everywhere else).
// Not used as actual listing data anywhere anymore -- see apps/admin/src/lib/itemsApi.ts and
// App.tsx for the real /admin/items-backed listings.
const MOCK_LISTINGS: Listing[] = [
  {
    id: "l1",
    title: "iPhone 16 Pro",
    description: "",
    imageUrl: null,
    valueUsd: 999,
    marginPct: 15,
    ticketPriceUsd: 1,
    ticketCount: 1149,
    ticketsSold: 812,
    status: "active",
    rerollThreshold: rerollThresholdPct(15),
    endsAt: new Date().toISOString(),
  },
  {
    id: "l2",
    title: "PlayStation 5 Pro",
    description: "",
    imageUrl: null,
    valueUsd: 699,
    marginPct: 15,
    ticketPriceUsd: 1,
    ticketCount: 804,
    ticketsSold: 804,
    status: "ended",
    rerollThreshold: rerollThresholdPct(15),
    endsAt: new Date().toISOString(),
  },
  {
    id: "l3",
    title: "MacBook Air M4",
    description: "",
    imageUrl: null,
    valueUsd: 1099,
    marginPct: 12,
    ticketPriceUsd: 1,
    ticketCount: 1231,
    ticketsSold: 140,
    status: "active",
    rerollThreshold: rerollThresholdPct(12),
    endsAt: new Date().toISOString(),
  },
  {
    id: "l4",
    title: "Rolex Oyster Perpetual",
    description: "",
    imageUrl: null,
    valueUsd: 6450,
    marginPct: 18,
    ticketPriceUsd: 1,
    ticketCount: 7611,
    ticketsSold: 0,
    status: "paused",
    rerollThreshold: rerollThresholdPct(18),
    endsAt: new Date().toISOString(),
  },
];

export const MOCK_PLATFORM_STATS = {
  totalUsers: 8_412,
  totalTicketsSold: 96_204,
  activeListings: MOCK_LISTINGS.filter((l) => l.status === "active").length,
  revenue30dUsd: 21_340,
};

export interface PlatformSettings {
  usdToTomanRate: number;
  rateUpdatedBy: string;
  rateUpdatedAt: string; // display string, e.g. "Sep 2, 2026"
  defaultTicketPriceUsd: number;
  defaultMarginPct: number;
}

export const MOCK_SETTINGS: PlatformSettings = {
  usdToTomanRate: 579_000,
  rateUpdatedBy: "admin@raffle",
  rateUpdatedAt: "Sep 2, 2026",
  defaultTicketPriceUsd: 1,
  defaultMarginPct: 15,
};
