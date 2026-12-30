// Raffle Hub P3 admin contracts: sponsor applications, campaign review /
// escrow queue, and sponsor economics settings (27 Dec 2026).
//
// Backend is built in parallel, so every normalizer tolerates wrapper/alias
// variants (bare array or wrapped list, camelCase or snake_case, nested
// channel/sponsor/quote objects) and never invents data — unknown fields
// stay undefined and the UI hides them. A 404/501 from a queue endpoint is
// reported as `unavailable` (graceful empty state) instead of an error, so
// the admin panel keeps working before the backend routes land.
//
// Assumed contracts (flagged for waley/Charlie to confirm):
//   GET  /api/admin/sponsors   -> { sponsors: [...] } (or bare array)
//   POST /api/admin/sponsors/:id/approve  body { note? }
//   POST /api/admin/sponsors/:id/reject   body { reason? }
//   POST /api/admin/sponsors/:id/ban      body { reason }
//   POST /api/admin/sponsors/:id/unban    body {}
//   GET  /api/admin/campaigns  -> { campaigns: [...] } (or bare array)
//   POST /api/admin/campaigns/:id/approve         body { note? }
//   POST /api/admin/campaigns/:id/reject          body { reason? }
//   POST /api/admin/campaigns/:id/confirm-escrow  body { note? }
// Action bodies follow the existing review-queue pattern (reviewsApi.ts):
// approve sends { note }, reject sends { reason } — not both keys, in case
// the backend validates unknown fields strictly.
// Economics live in the existing flat GET/PUT /api/admin/settings payload
// (Settings.tsx): read from flat keys or a nested `economics` object, write
// back ONLY the flat keys the admin actually changed, so an older backend
// that ignores unknown keys is never sent a full economics block it did
// not ask for. Canonical write keys: sponsorMarginPercent,
// sponsorSharePercent, listingFeeUsd, minPrizeUsd, maxPrizeUsd,
// minDurationDays, maxDurationDays, newSponsorCapUsd,
// newSponsorWeeklyCampaignLimit.
//
// Economics model (plan.md, with the 27 Dec correction): ticket price flat
// $1; ticket count = ceil(prize x (1 + margin) / price); draw threshold =
// prize / ticket price (NOT 77 for a $100 prize — threshold is 100, so at
// threshold the sponsor recovers the full prize and nets $0; below
// threshold buyers are refunded and escrow returns to the sponsor in
// full). Revenue above the prize splits sponsor/platform by share %
// (default 50/50). Defaults: margin 30%, share 50%, listing fee $0,
// prize $10-$1,000, duration 1-14 days, new-sponsor cap $200 + 2/week.
import { apiErrorMessage, apiFetch } from "@/lib/api";

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function pick(record: Record<string, unknown>, keys: string[]): unknown {
  for (const key of keys) {
    if (record[key] !== undefined && record[key] !== null) return record[key];
  }
  return undefined;
}

function num(value: unknown): number | undefined {
  const n = Number(value);
  return value === undefined || value === null || value === "" || !Number.isFinite(n)
    ? undefined
    : n;
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function extractList(data: unknown, keys: string[]): Record<string, unknown>[] {
  if (Array.isArray(data)) return data.map(asRecord);
  const obj = asRecord(data);
  for (const key of [...keys, "items", "results", "data"]) {
    if (Array.isArray(obj[key])) return (obj[key] as unknown[]).map(asRecord);
  }
  return [];
}

function normalizeStatus(raw: unknown): string {
  return String(raw ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
}

// --- Sponsors --------------------------------------------------------------

export type SponsorStatus = "pending" | "verified" | "rejected" | "banned" | "unknown";

export interface Sponsor {
  id: string;
  channelTitle: string;
  channelUsername?: string;
  avatarUrl?: string;
  subscriberCount?: number;
  status: SponsorStatus;
  rawStatus?: string;
  campaignsCount?: number;
  earningsUsd?: number;
  prizesPaidUsd?: number;
  ownerLabel?: string;
  verifyMethod?: string;
  verifiedAt?: string;
  createdAt?: string;
  note?: string;
}

const SPONSOR_STATUS_ALIASES: Record<string, SponsorStatus> = {
  pending: "pending",
  pending_review: "pending",
  awaiting_review: "pending",
  applied: "pending",
  submitted: "pending",
  verified: "verified",
  approved: "verified",
  active: "verified",
  rejected: "rejected",
  declined: "rejected",
  banned: "banned",
  suspended: "banned",
  blocked: "banned",
};

export function normalizeSponsorStatus(raw: unknown, bannedFlag?: unknown): SponsorStatus {
  if (bannedFlag === true) return "banned";
  return SPONSOR_STATUS_ALIASES[normalizeStatus(raw)] ?? "unknown";
}

export function normalizeSponsor(raw: unknown): Sponsor | null {
  const r = asRecord(raw);
  const id = pick(r, ["id", "sponsorId", "_id"]);
  if (id === undefined) return null;
  const channel = asRecord(pick(r, ["channel", "telegramChannel"]));
  const owner = asRecord(pick(r, ["owner", "user", "admin"]));
  const username = str(
    pick(r, ["channelUsername", "channel_username", "username", "handle"]) ??
      pick(channel, ["username", "channelUsername", "handle"]),
  )?.replace(/^@/, "");
  const title =
    str(pick(r, ["channelTitle", "channel_title", "title", "name"]) ?? pick(channel, ["title", "name"])) ??
    (username ? `@${username}` : `Sponsor ${String(id)}`);
  const ownerUsername = str(pick(owner, ["username", "telegramUsername"]) ?? pick(r, ["ownerUsername", "applicantUsername"]));
  const ownerId = pick(r, ["userId", "ownerId", "applicantId"]) ?? pick(owner, ["id", "userId", "telegramId"]);
  const rawStatus = str(pick(r, ["status"]));
  return {
    id: String(id),
    channelTitle: title,
    channelUsername: username,
    avatarUrl: str(
      pick(r, ["avatarUrl", "avatar_url", "photoUrl", "imageUrl"]) ??
        pick(channel, ["avatarUrl", "avatar_url", "photoUrl"]),
    ),
    subscriberCount: num(
      pick(r, ["subscriberCount", "subscriber_count", "subscribers", "memberCount"]) ??
        pick(channel, ["subscriberCount", "subscriber_count", "subscribers", "memberCount"]),
    ),
    status: normalizeSponsorStatus(rawStatus, pick(r, ["banned", "isBanned"])),
    rawStatus,
    campaignsCount: num(pick(r, ["campaignsCount", "campaignsRun", "campaignCount", "totalCampaigns", "campaigns"])),
    earningsUsd: num(pick(r, ["earningsUsd", "totalEarningsUsd", "earnings", "shareEarnedUsd"])),
    prizesPaidUsd: num(pick(r, ["prizesPaidUsd", "totalPrizesPaidUsd", "prizesPaid"])),
    ownerLabel: ownerUsername
      ? `@${ownerUsername.replace(/^@/, "")}`
      : ownerId !== undefined
        ? `#${String(ownerId)}`
        : undefined,
    verifyMethod: str(pick(r, ["verifyMethod", "verify_method", "verificationMethod"])),
    verifiedAt: str(pick(r, ["verifiedAt", "verified_at", "approvedAt"])),
    createdAt: str(pick(r, ["createdAt", "created_at", "appliedAt"])),
    note: str(pick(r, ["note", "reviewNote", "rejectionReason", "banReason", "reason"])),
  };
}

export function normalizeSponsors(data: unknown): Sponsor[] {
  return extractList(data, ["sponsors", "applications", "requests"])
    .map(normalizeSponsor)
    .filter((s): s is Sponsor => s !== null);
}

export const SPONSOR_STATUS_LABELS: Record<SponsorStatus, string> = {
  pending: "Pending review",
  verified: "Verified",
  rejected: "Rejected",
  banned: "Banned",
  unknown: "Unknown",
};

export function sponsorStatusPill(status: SponsorStatus): string {
  switch (status) {
    case "pending":
      return "pill-gold";
    case "verified":
      return "pill-teal";
    case "rejected":
    case "banned":
      return "pill-coral";
    default:
      return "pill-muted";
  }
}

/** Pending sponsors first (the queue), then newest-known order preserved. */
export function sortSponsors(sponsors: Sponsor[]): Sponsor[] {
  const rank: Record<SponsorStatus, number> = { pending: 0, verified: 1, rejected: 2, banned: 3, unknown: 4 };
  return [...sponsors].sort((a, b) => rank[a.status] - rank[b.status]);
}

export function filterSponsors(
  sponsors: Sponsor[],
  status: SponsorStatus | "all",
  query: string,
): Sponsor[] {
  const q = query.trim().toLowerCase();
  return sponsors.filter((s) => {
    if (status !== "all" && s.status !== status) return false;
    if (!q) return true;
    return [s.channelTitle, s.channelUsername, s.ownerLabel, s.id, s.status]
      .filter(Boolean)
      .some((field) => String(field).toLowerCase().includes(q));
  });
}

export type SponsorAction = "approve" | "reject" | "ban" | "unban";

/** approve {note}, reject/ban {reason}, unban {}. The backend rejects unknown fields. */
export function sponsorActionBody(action: SponsorAction, note?: string): Record<string, unknown> {
  const text = note?.trim() || undefined;
  switch (action) {
    case "approve":
      return { note: text };
    case "reject":
      return { reason: text };
    case "ban":
      return { reason: text };
    case "unban":
      return {};
  }
}

// --- Campaigns -------------------------------------------------------------

export type CampaignStatus =
  | "pending_review"
  | "awaiting_escrow"
  | "live"
  | "paused"
  | "cancelled"
  | "rejected"
  | "completed"
  | "voided"
  | "unknown";

export type EscrowStatus =
  | "none"
  | "awaiting"
  | "submitted"
  | "locked"
  | "released"
  | "paid_out"
  | "unknown";

export interface Campaign {
  id: string;
  title: string;
  description?: string;
  imageUrl?: string;
  prizeUsd?: number;
  ticketPriceUsd?: number;
  durationDays?: number;
  startsAt?: string;
  endsAt?: string;
  sponsorId?: string;
  sponsorTitle?: string;
  sponsorUsername?: string;
  sponsorAvatarUrl?: string;
  status: CampaignStatus;
  rawStatus?: string;
  escrowStatus: EscrowStatus;
  escrowAmountUsd?: number;
  escrowReceiptRef?: string;
  category?: string;
  ticketsSold?: number;
  ticketCount?: number;
  thresholdTickets?: number;
  marginPercent?: number;
  sharePercent?: number;
  listingFeeUsd?: number;
  createdAt?: string;
  reviewNote?: string;
  settlementStatus?: string;
  endRequestedAt?: number;
}

const CAMPAIGN_STATUS_ALIASES: Record<string, CampaignStatus> = {
  pending_review: "pending_review",
  pending: "pending_review",
  awaiting_review: "pending_review",
  in_review: "pending_review",
  submitted: "pending_review",
  awaiting_escrow: "awaiting_escrow",
  escrow_pending: "awaiting_escrow",
  approved: "awaiting_escrow",
  approved_awaiting_escrow: "awaiting_escrow",
  live: "live",
  active: "live",
  open: "live",
  running: "live",
  paused: "paused",
  cancelled: "cancelled",
  canceled: "cancelled",
  rejected: "rejected",
  declined: "rejected",
  completed: "completed",
  drawn: "completed",
  ended: "completed",
  refunded: "completed",
  finished: "completed",
  settled: "completed",
  expired: "cancelled",
  voided: "voided",
};

export function normalizeCampaignStatus(raw: unknown): CampaignStatus {
  return CAMPAIGN_STATUS_ALIASES[normalizeStatus(raw)] ?? "unknown";
}

const ESCROW_STATUS_ALIASES: Record<string, EscrowStatus> = {
  none: "none",
  not_required: "none",
  awaiting: "awaiting",
  pending: "awaiting",
  awaiting_escrow: "awaiting",
  submitted: "submitted",
  // What the backend sends once the sponsor submits a receipt.
  pending_review: "submitted",
  receipt_submitted: "submitted",
  under_review: "submitted",
  locked: "locked",
  held: "locked",
  confirmed: "locked",
  funded: "locked",
  released: "released",
  returned: "released",
  refunded: "released",
  paid_out: "paid_out",
  paid: "paid_out",
};

export function normalizeEscrowStatus(raw: unknown, campaignStatus?: CampaignStatus): EscrowStatus {
  const mapped = ESCROW_STATUS_ALIASES[normalizeStatus(raw)];
  if (mapped) return mapped;
  if (raw !== undefined && raw !== null && String(raw).trim()) return "unknown";
  // No escrow field exposed: derive the only safe display value from the
  // campaign status itself (never claim money is locked without evidence).
  if (campaignStatus === "awaiting_escrow") return "awaiting";
  if (campaignStatus === "pending_review" || campaignStatus === "rejected") return "none";
  return "unknown";
}

function percentFrom(record: Record<string, unknown>, percentKeys: string[], bpsKeys: string[]): number | undefined {
  const pct = num(pick(record, percentKeys));
  if (pct !== undefined) return pct;
  const bps = num(pick(record, bpsKeys));
  return bps === undefined ? undefined : bps / 100;
}

export function normalizeCampaign(raw: unknown): Campaign | null {
  const r = asRecord(raw);
  const id = pick(r, ["id", "campaignId", "itemId", "_id"]);
  if (id === undefined) return null;
  const sponsor = asRecord(pick(r, ["sponsor", "channel"]));
  const quote = asRecord(pick(r, ["quote", "economics", "pricing"]));
  const escrow = asRecord(pick(r, ["escrow"]));
  const rawStatus = str(pick(r, ["status"]));
  const status = normalizeCampaignStatus(rawStatus);
  const sponsorUsername = str(
    pick(sponsor, ["channelUsername", "username", "handle"]) ??
      pick(r, ["sponsorUsername", "channelUsername"]),
  )?.replace(/^@/, "");
  return {
    id: String(id),
    title: str(pick(r, ["title", "name", "prizeTitle"])) ?? `Campaign ${String(id)}`,
    description: str(pick(r, ["description", "prizeDescription"])),
    imageUrl: str(pick(r, ["displayImageUrl", "imageUrl", "image_url", "photoUrl", "coverUrl"])),
    prizeUsd: num(pick(r, ["prizeUsd", "prizeValueUsd", "prize_value_usd", "prizeAmountUsd", "prize"]) ?? pick(quote, ["prizeUsd", "prizeValueUsd"])),
    ticketPriceUsd: num(pick(r, ["ticketPriceUsd", "ticket_price_usd", "ticketPrice"]) ?? pick(quote, ["ticketPriceUsd"])),
    durationDays: num(pick(r, ["durationDays", "duration_days", "duration"])),
    startsAt: str(pick(r, ["startsAt", "startAt", "starts_at"])),
    endsAt: str(pick(r, ["endsAt", "endAt", "deadline", "ends_at", "drawAt"])),
    sponsorId: (() => {
      const v = pick(r, ["sponsorId", "sponsor_id"]) ?? pick(sponsor, ["id", "sponsorId"]);
      return v === undefined ? undefined : String(v);
    })(),
    sponsorTitle: str(
      pick(sponsor, ["channelTitle", "title", "name"]) ?? pick(r, ["sponsorTitle", "channelTitle", "sponsorName"]),
    ),
    sponsorUsername,
    sponsorAvatarUrl: str(pick(sponsor, ["avatarUrl", "avatar_url", "photoUrl"]) ?? pick(r, ["sponsorAvatarUrl"])),
    status,
    rawStatus,
    escrowStatus: normalizeEscrowStatus(
      pick(r, ["escrowStatus", "escrow_status"]) ?? pick(escrow, ["status"]),
      status,
    ),
    escrowAmountUsd: num(
      pick(r, ["escrowAmountUsd", "escrow_amount_usd", "escrowDueUsd", "escrowUsd"]) ??
        pick(escrow, ["amountUsd", "amount", "dueUsd"]) ??
        pick(quote, ["escrowDueUsd", "escrowAmountUsd"]),
    ),
    escrowReceiptRef: str(
      pick(r, ["escrowReceiptRef", "escrowReceiptReference", "receiptReference", "receiptRef"]) ??
        pick(escrow, ["receiptRef", "receiptReference", "reference"]),
    ),
    category: str(pick(r, ["category"])),
    ticketsSold: num(pick(r, ["ticketsSold", "tickets_sold", "soldCount"])),
    ticketCount: num(
      pick(r, ["ticketCount", "totalTickets", "ticketsTotal", "maxTickets"]) ??
        pick(quote, ["ticketCount", "totalTickets"]),
    ),
    thresholdTickets: num(
      pick(r, ["thresholdTickets", "threshold", "rerollThreshold", "drawThreshold"]) ??
        pick(quote, ["thresholdTickets", "threshold", "rerollThreshold"]),
    ),
    marginPercent: percentFrom(
      { ...quote, ...r },
      ["marginPercent", "marginPct", "sponsorMarginPercent", "sponsorMarginPct"],
      ["marginBps", "sponsorMarginBps"],
    ),
    sharePercent: percentFrom(
      { ...quote, ...r },
      ["sharePercent", "sharePct", "sponsorSharePercent", "sponsorSharePct"],
      ["shareBps", "sponsorShareBps"],
    ),
    listingFeeUsd: num(pick(r, ["listingFeeUsd", "listing_fee_usd"]) ?? pick(quote, ["listingFeeUsd"])),
    createdAt: str(pick(r, ["createdAt", "created_at", "submittedAt"])),
    reviewNote: str(pick(r, ["reviewNote", "note", "rejectionReason", "reason"])),
    settlementStatus: str(pick(r, ["settlementStatus"])),
    endRequestedAt: num(pick(r, ["endRequestedAt"])),
  };
}

export function normalizeCampaigns(data: unknown): Campaign[] {
  return extractList(data, ["campaigns", "requests", "sponsoredCampaigns"])
    .map(normalizeCampaign)
    .filter((c): c is Campaign => c !== null);
}

export const CAMPAIGN_STATUS_LABELS: Record<CampaignStatus, string> = {
  pending_review: "Pending review",
  awaiting_escrow: "Awaiting escrow",
  live: "Live",
  paused: "Paused",
  cancelled: "Cancelled",
  rejected: "Rejected",
  completed: "Completed",
  voided: "Voided",
  unknown: "Unknown",
};

export function campaignStatusPill(status: CampaignStatus): string {
  switch (status) {
    case "pending_review":
    case "awaiting_escrow":
      return "pill-gold";
    case "live":
      return "pill-teal";
    case "paused":
      return "pill-violet";
    case "cancelled":
    case "rejected":
    case "voided":
      return "pill-coral";
    default:
      return "pill-muted";
  }
}

export const ESCROW_STATUS_LABELS: Record<EscrowStatus, string> = {
  none: "No escrow yet",
  awaiting: "Escrow awaiting",
  submitted: "Receipt submitted",
  locked: "Escrow locked",
  released: "Escrow returned",
  paid_out: "Escrow paid out",
  unknown: "Escrow unknown",
};

export function escrowStatusPill(status: EscrowStatus): string {
  switch (status) {
    case "locked":
    case "paid_out":
      return "pill-teal";
    case "awaiting":
    case "submitted":
      return "pill-gold";
    case "released":
      return "pill-violet";
    default:
      return "pill-muted";
  }
}

/** Review queue first: pending_review, then awaiting_escrow, then the rest. */
export function sortCampaigns(campaigns: Campaign[]): Campaign[] {
  const rank: Record<CampaignStatus, number> = {
    pending_review: 0,
    awaiting_escrow: 1,
    live: 2,
    paused: 3,
    unknown: 4,
    completed: 5,
    cancelled: 6,
    rejected: 7,
    voided: 8,
  };
  return [...campaigns].sort((a, b) => rank[a.status] - rank[b.status]);
}

export function filterCampaigns(
  campaigns: Campaign[],
  status: CampaignStatus | "all",
  query: string,
): Campaign[] {
  const q = query.trim().toLowerCase();
  return campaigns.filter((c) => {
    if (status !== "all" && c.status !== status) return false;
    if (!q) return true;
    return [
      c.title, c.sponsorTitle, c.sponsorUsername, c.category, c.id, c.status,
      c.escrowReceiptRef, c.prizeUsd !== undefined ? String(c.prizeUsd) : undefined,
    ]
      .filter(Boolean)
      .some((field) => String(field).toLowerCase().includes(q));
  });
}

export type CampaignAction =
  | "approve"
  | "reject"
  | "confirm-escrow"
  | "reject-escrow"
  | "end"
  | "void"
  | "release-share";

/** approve/confirm/end {note}, rejections and void {reason}, release-share {}. */
export function campaignActionBody(action: CampaignAction, note?: string): Record<string, unknown> {
  const text = note?.trim() || undefined;
  if (action === "release-share") return {};
  return action === "reject" || action === "reject-escrow" || action === "void"
    ? { reason: text }
    : { note: text };
}

// --- Quote / economics model ------------------------------------------------

export interface CampaignQuote {
  ticketCount: number;
  thresholdTickets: number;
  escrowDueUsd: number;
  selloutRevenueUsd: number;
  surplusUsd: number;
  sponsorShareUsd: number;
  platformShareUsd: number;
  /** Sponsor net at exactly threshold: $0 by construction (correction). */
  sponsorNetAtThresholdUsd: number;
  /** True when any figure was derived locally rather than sent by backend. */
  derived: boolean;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Corrected hub economics: threshold = prize / ticket price, so at
 * threshold ticket revenue reimburses the sponsor's escrow exactly
 * (net $0); only revenue above the prize is surplus, split by share %.
 * Below threshold: full buyer refunds + escrow back in full.
 * Example: $100 prize, 30% margin, 50% share, $1 tickets -> 130 tickets,
 * threshold 100, sellout sponsor $100 back + $15, platform $15.
 */
export function campaignQuote(
  prizeUsd: number,
  options: {
    marginPercent?: number;
    sharePercent?: number;
    ticketPriceUsd?: number;
    listingFeeUsd?: number;
  } = {},
): CampaignQuote {
  const margin = options.marginPercent ?? DEFAULT_ECONOMICS.sponsorMarginPercent;
  const share = options.sharePercent ?? DEFAULT_ECONOMICS.sponsorSharePercent;
  const price = options.ticketPriceUsd && options.ticketPriceUsd > 0 ? options.ticketPriceUsd : 1;
  const fee = options.listingFeeUsd ?? 0;
  const ticketCount = Math.max(1, Math.ceil((prizeUsd * (1 + margin / 100)) / price));
  const thresholdTickets = Math.max(1, Math.ceil(prizeUsd / price));
  const selloutRevenueUsd = round2(ticketCount * price);
  const surplusUsd = round2(Math.max(0, selloutRevenueUsd - prizeUsd));
  const sponsorShareUsd = round2((surplusUsd * share) / 100);
  return {
    ticketCount,
    thresholdTickets,
    escrowDueUsd: round2(prizeUsd + fee),
    selloutRevenueUsd,
    surplusUsd,
    sponsorShareUsd,
    platformShareUsd: round2(surplusUsd - sponsorShareUsd),
    sponsorNetAtThresholdUsd: round2(Math.min(prizeUsd, thresholdTickets * price) - prizeUsd),
    derived: true,
  };
}

/** Backend quote fields win; missing figures are derived from the prize and
 *  the campaign's snapshot margin/share (or defaults) and flagged derived. */
export function resolveCampaignQuote(campaign: Campaign): CampaignQuote | null {
  if (campaign.prizeUsd === undefined || campaign.prizeUsd <= 0) return null;
  const local = campaignQuote(campaign.prizeUsd, {
    marginPercent: campaign.marginPercent,
    sharePercent: campaign.sharePercent,
    ticketPriceUsd: campaign.ticketPriceUsd,
    listingFeeUsd: campaign.listingFeeUsd,
  });
  const hasServerQuote =
    campaign.ticketCount !== undefined &&
    campaign.thresholdTickets !== undefined &&
    campaign.escrowAmountUsd !== undefined;
  // Never guess a ticket price: without one there is nothing to derive from.
  if (!hasServerQuote && !campaign.ticketPriceUsd) return null;
  return {
    ...local,
    ticketCount: campaign.ticketCount ?? local.ticketCount,
    thresholdTickets: campaign.thresholdTickets ?? local.thresholdTickets,
    escrowDueUsd: campaign.escrowAmountUsd ?? local.escrowDueUsd,
    derived: !hasServerQuote,
  };
}

// --- Economics settings ------------------------------------------------------

export interface SponsorEconomics {
  sponsorMarginPercent: number;
  sponsorSharePercent: number;
  listingFeeUsd: number;
  minPrizeUsd: number;
  maxPrizeUsd: number;
  minDurationDays: number;
  maxDurationDays: number;
  newSponsorCapUsd: number;
  newSponsorWeeklyCampaignLimit: number;
}

export type EconomicsKey = keyof SponsorEconomics;

export const DEFAULT_ECONOMICS: SponsorEconomics = {
  sponsorMarginPercent: 30,
  sponsorSharePercent: 50,
  listingFeeUsd: 0,
  minPrizeUsd: 10,
  maxPrizeUsd: 1000,
  minDurationDays: 1,
  maxDurationDays: 14,
  newSponsorCapUsd: 200,
  newSponsorWeeklyCampaignLimit: 2,
};

export const ECONOMICS_FIELDS: Array<{
  key: EconomicsKey;
  label: string;
  hint: string;
  min: number;
  max: number;
  step: string;
  integer?: boolean;
}> = [
  { key: "sponsorMarginPercent", label: "Sponsored margin (%)", hint: "Ticket count = prize × (1 + margin). Default 30%.", min: 0, max: 90, step: "1" },
  { key: "sponsorSharePercent", label: "Sponsor share of surplus (%)", hint: "Revenue above the prize splits sponsor/platform. Default 50%.", min: 0, max: 100, step: "1" },
  { key: "listingFeeUsd", label: "Listing fee (USD)", hint: "Charged on top of escrow. $0 for v1.", min: 0, max: 1000, step: "0.01" },
  { key: "minPrizeUsd", label: "Minimum prize (USD)", hint: "Smallest sponsored prize. Default $10.", min: 1, max: 100000, step: "1" },
  { key: "maxPrizeUsd", label: "Maximum prize (USD)", hint: "Largest sponsored prize. Default $1,000.", min: 1, max: 100000, step: "1" },
  { key: "minDurationDays", label: "Minimum duration (days)", hint: "Shortest campaign. Default 1.", min: 1, max: 14, step: "1", integer: true },
  { key: "maxDurationDays", label: "Maximum duration (days)", hint: "Longest campaign. Default 14.", min: 1, max: 14, step: "1", integer: true },
  { key: "newSponsorCapUsd", label: "New sponsor prize cap (USD)", hint: "Until first successful draw. Default $200.", min: 1, max: 100000, step: "1" },
  { key: "newSponsorWeeklyCampaignLimit", label: "New sponsor campaigns / week", hint: "Until first successful draw. Default 2.", min: 1, max: 20, step: "1", integer: true },
];

const ECONOMICS_ALIASES: Record<EconomicsKey, string[]> = {
  sponsorMarginPercent: ["sponsorMarginPercent", "sponsorMarginPct", "marginPercent", "sponsoredMarginPercent", "marginPct"],
  sponsorSharePercent: ["sponsorSharePercent", "sponsorSharePct", "sharePercent", "sponsorShare"],
  listingFeeUsd: ["listingFeeUsd", "listing_fee_usd", "listingFee"],
  minPrizeUsd: ["minPrizeUsd", "min_prize_usd", "minPrize"],
  maxPrizeUsd: ["maxPrizeUsd", "max_prize_usd", "maxPrize"],
  minDurationDays: ["minDurationDays", "min_duration_days", "minDuration"],
  maxDurationDays: ["maxDurationDays", "max_duration_days", "maxDuration"],
  newSponsorCapUsd: ["newSponsorCapUsd", "new_sponsor_cap_usd", "newSponsorPrizeCapUsd", "newSponsorCap", "newSponsorMaxPrizeUsd"],
  newSponsorWeeklyCampaignLimit: [
    "newSponsorWeeklyCampaignLimit",
    "newSponsorWeeklyCap",
    "newSponsorWeeklyLimit",
    "newSponsorCampaignsPerWeek",
  ],
};

/**
 * Read economics from a settings payload: flat keys on `settings`, a nested
 * `settings.economics` / top-level `economics` object, or bps variants for
 * margin/share. Missing fields fall back to the decided defaults and are
 * reported in `present` so the UI can say defaults are shown.
 */
export function normalizeEconomics(data: unknown): {
  economics: SponsorEconomics;
  present: Record<EconomicsKey, boolean>;
} {
  const root = asRecord(data);
  const settings = asRecord(root.settings ?? root);
  const nested = asRecord(settings.sponsorEconomics ?? settings.economics ?? root.sponsorEconomics ?? root.economics);
  const merged: Record<string, unknown> = { ...settings, ...nested };
  const economics = { ...DEFAULT_ECONOMICS };
  const present = {} as Record<EconomicsKey, boolean>;
  for (const { key } of ECONOMICS_FIELDS) {
    let value = num(pick(merged, ECONOMICS_ALIASES[key]));
    if (value === undefined && (key === "sponsorMarginPercent" || key === "sponsorSharePercent")) {
      const bps = num(
        pick(merged, key === "sponsorMarginPercent"
          ? ["sponsorMarginBps", "marginBps"]
          : ["sponsorShareBps", "shareBps"]),
      );
      if (bps !== undefined) value = bps / 100;
    }
    present[key] = value !== undefined;
    if (value !== undefined) economics[key] = value;
  }
  return { economics, present };
}

export function validateEconomics(
  input: Record<EconomicsKey, string>,
): { ok: true; value: SponsorEconomics } | { ok: false; error: string } {
  const value = {} as SponsorEconomics;
  for (const field of ECONOMICS_FIELDS) {
    const raw = input[field.key]?.trim() ?? "";
    const n = Number(raw);
    if (!raw || !Number.isFinite(n)) return { ok: false, error: `${field.label} must be a number.` };
    if (field.integer && !Number.isInteger(n)) {
      return { ok: false, error: `${field.label} must be a whole number of days/campaigns.` };
    }
    if (n < field.min || n > field.max) {
      return { ok: false, error: `${field.label} must be between ${field.min} and ${field.max}.` };
    }
    value[field.key] = n;
  }
  if (value.minPrizeUsd >= value.maxPrizeUsd) {
    return { ok: false, error: "Minimum prize must be less than maximum prize." };
  }
  if (value.minDurationDays > value.maxDurationDays) {
    return { ok: false, error: "Minimum duration must not exceed maximum duration." };
  }
  if (value.newSponsorCapUsd < value.minPrizeUsd || value.newSponsorCapUsd > value.maxPrizeUsd) {
    return {
      ok: false,
      error: "New sponsor cap must sit between the minimum and maximum prize.",
    };
  }
  return { ok: true, value };
}

/** Only the economics keys the admin changed — merged into the existing
 *  flat settings PUT body by Settings.tsx. */
export function economicsChangedBody(
  baseline: SponsorEconomics,
  next: SponsorEconomics,
): { sponsorEconomics?: Record<string, number> } {
  const map: Record<EconomicsKey, string> = {
    sponsorMarginPercent: "marginPct",
    sponsorSharePercent: "shareBps",
    listingFeeUsd: "listingFeeUsd",
    minPrizeUsd: "minPrizeUsd",
    maxPrizeUsd: "maxPrizeUsd",
    minDurationDays: "minDurationDays",
    maxDurationDays: "maxDurationDays",
    newSponsorCapUsd: "newSponsorMaxPrizeUsd",
    newSponsorWeeklyCampaignLimit: "newSponsorWeeklyCap",
  };
  const inner: Record<string, number> = {};
  for (const { key } of ECONOMICS_FIELDS) {
    if (next[key] !== baseline[key]) {
      inner[map[key]] = key === "sponsorSharePercent" ? Math.round(next[key] * 100) : next[key];
    }
  }
  return Object.keys(inner).length ? { sponsorEconomics: inner } : {};
}

export function economicsInputs(economics: SponsorEconomics): Record<EconomicsKey, string> {
  return Object.fromEntries(
    ECONOMICS_FIELDS.map(({ key }) => [key, String(economics[key])]),
  ) as Record<EconomicsKey, string>;
}

// --- API calls ---------------------------------------------------------------

export interface QueueResult<T> {
  items: T[];
  /** True when the backend route does not exist yet (404/501). */
  unavailable: boolean;
}

async function fetchQueue<T>(
  token: string,
  path: string,
  normalize: (data: unknown) => T[],
  fallback: string,
): Promise<QueueResult<T>> {
  const res = await apiFetch(path, { token });
  if (res.status === 404 || res.status === 501) return { items: [], unavailable: true };
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(apiErrorMessage(data, fallback, res.status, res.headers));
  return { items: normalize(data), unavailable: false };
}

// Backend queue lists default to ONE status (sponsors: pending, campaigns:
// pending_review) — fetching without ?status= hid approved sponsors and
// awaiting-escrow campaigns entirely (Joe couldn't find his escrow receipt,
// 27 Dec 2026). Fetch every status and merge, deduped by id.
async function fetchAllStatuses<T extends { id: string }>(
  token: string,
  base: string,
  statuses: string[],
  normalize: (data: unknown) => T[],
  sort: (items: T[]) => T[],
  fallback: string,
): Promise<QueueResult<T>> {
  const results = await Promise.all(
    statuses.map((status) => fetchQueue(token, `${base}?status=${status}`, normalize, fallback)),
  );
  if (results.every((r) => r.unavailable)) return { items: [], unavailable: true };
  const byId = new Map<string, T>();
  for (const r of results) for (const item of r.items) byId.set(item.id, item);
  return { items: sort([...byId.values()]), unavailable: false };
}

export function fetchSponsors(token: string): Promise<QueueResult<Sponsor>> {
  return fetchAllStatuses(
    token,
    "/api/admin/sponsors",
    ["pending", "verified", "rejected", "banned"],
    normalizeSponsors,
    sortSponsors,
    "Couldn't load sponsors.",
  );
}

export function fetchCampaigns(token: string): Promise<QueueResult<Campaign>> {
  return fetchAllStatuses(
    token,
    "/api/admin/campaigns",
    ["pending_review", "awaiting_escrow", "live", "rejected", "cancelled", "expired", "settled", "refunded", "voided"],
    normalizeCampaigns,
    sortCampaigns,
    "Couldn't load campaigns.",
  );
}

async function postAction<T>(
  token: string,
  path: string,
  body: Record<string, unknown>,
  normalizeOne: (data: unknown) => T | null,
  fallback: string,
): Promise<T | null> {
  const res = await apiFetch(path, { method: "POST", token, body });
  if (res.status === 404 || res.status === 501) {
    throw new Error("This hub endpoint isn't available on the backend yet (404). Nothing was changed.");
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(apiErrorMessage(data, fallback, res.status, res.headers));
  return normalizeOne(data);
}

export function sponsorAction(
  token: string,
  id: string,
  action: SponsorAction,
  note?: string,
): Promise<Sponsor | null> {
  return postAction(
    token,
    `/api/admin/sponsors/${encodeURIComponent(id)}/${action}`,
    sponsorActionBody(action, note),
    (data) => normalizeSponsor(asRecord(data).sponsor ?? data),
    `Couldn't ${action} this sponsor.`,
  );
}

export function campaignAction(
  token: string,
  id: string,
  action: CampaignAction,
  note?: string,
): Promise<Campaign | null> {
  const path =
    action === "confirm-escrow" ? "escrow/confirm" : action === "reject-escrow" ? "escrow/reject" : action;
  return postAction(
    token,
    `/api/admin/campaigns/${encodeURIComponent(id)}/${path}`,
    campaignActionBody(action, note),
    (data) => normalizeCampaign(asRecord(data).campaign ?? data),
    "Couldn't update this campaign.",
  );
}
