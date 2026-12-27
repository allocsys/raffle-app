// Raffle Hub P2 -- sponsor (channel admin) domain logic: quote economics,
// payload normalizers, and form validation. Pure functions only; the hub
// screen (screens/SponsorHub.tsx) owns fetching/rendering.
//
// Economics (plan.md hub section + PR #83 addendum, 27 Dec 2026):
// sponsored margin 30%, ticket price $1 flat, revenue first reimburses the
// sponsor's escrow up to the prize value, surplus above the prize splits
// 50/50 sponsor/platform (sponsor share floored to the cent, remainder cent
// to the platform). Threshold = prize / ticket price, so at threshold the
// sponsor is fully reimbursed (net $0 when the prize divides evenly by the
// ticket price, as it always does at $1). Below threshold buyers are
// refunded and the escrow returns to the sponsor in full.

export const SPONSOR_BOT_USERNAME = "MadRafflebot";
export const TICKET_PRICE_USD = 1;
export const SPONSOR_MARGIN_PCT = 30;
export const PRIZE_MIN_USD = 10;
export const PRIZE_MAX_USD = 1000;
export const NEW_SPONSOR_PRIZE_CAP_USD = 200;
export const DURATION_MIN_DAYS = 1;
export const DURATION_MAX_DAYS = 14;
/** Escrow window shown when the backend does not expose an expiry. */
export const ESCROW_WINDOW_HOURS = 72;

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
function numOrUndef(value: unknown): number | undefined {
  if (value == null || value === "") return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}
function str(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}
function firstStr(raw: Record<string, unknown>, keys: string[]): string | undefined {
  for (const k of keys) {
    const v = str(raw[k]);
    if (v) return v;
  }
  return undefined;
}
function firstNum(raw: Record<string, unknown>, keys: string[]): number | undefined {
  for (const k of keys) {
    const v = numOrUndef(raw[k]);
    if (v != null) return v;
  }
  return undefined;
}
/** Epoch ms from an ISO string / seconds / ms epoch value; undefined if absent. */
export function parseEpochMs(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return value < 1e11 ? value * 1000 : value;
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) return parsed;
    const numeric = Number(value);
    if (Number.isFinite(numeric) && numeric > 0) return parseEpochMs(numeric);
  }
  return undefined;
}

// ---- Quote math -----------------------------------------------------------

export interface SponsorQuote {
  prizeUsd: number;
  ticketPriceUsd: number;
  marginPct: number;
  /** ceil(prize * 1.3 / price) */
  ticketCount: number;
  /** ceil(prize / price) -- draw happens at or above this many tickets. */
  threshold: number;
  /** Escrow the sponsor deposits up front (= prize value). */
  escrowDueUsd: number;
  selloutRevenueUsd: number;
  /** Surplus above the prize at sellout, split 50/50. */
  selloutSurplusUsd: number;
  /** Sponsor's half of the surplus at sellout (floored to the cent). */
  selloutSponsorShareUsd: number;
  selloutPlatformShareUsd: number;
  /** Escrow back + share at sellout. */
  selloutSponsorTotalUsd: number;
  /** Sellout net for the sponsor (total minus escrow deposited). */
  selloutSponsorNetUsd: number;
  thresholdRevenueUsd: number;
  /** What the sponsor receives if sales stop exactly at the threshold. */
  thresholdSponsorTotalUsd: number;
  /** $0 at $1 tickets (fully reimbursed); general formula for other prices. */
  thresholdSponsorNetUsd: number;
  thresholdPlatformShareUsd: number;
  /** Below threshold: buyers refunded, escrow returned in full. */
  refundEscrowBackUsd: number;
  refundSponsorNetUsd: number;
}

const toCents = (usd: number) => Math.round(usd * 100);
const toUsd = (cents: number) => cents / 100;

/** Split revenue: reimburse escrow up to prize first, surplus 50/50. */
function splitRevenue(revenueCents: number, prizeCents: number) {
  const reimbursement = Math.min(revenueCents, prizeCents);
  const surplus = Math.max(0, revenueCents - prizeCents);
  const sponsorShare = Math.floor(surplus / 2); // floor cent for the sponsor
  const platformShare = surplus - sponsorShare;
  return { reimbursement, surplus, sponsorShare, platformShare };
}

export function quoteCampaign(
  prizeUsd: number,
  ticketPriceUsd: number = TICKET_PRICE_USD,
): SponsorQuote {
  const prizeCents = Math.max(0, toCents(Number.isFinite(prizeUsd) ? prizeUsd : 0));
  const priceCents = Math.max(1, toCents(ticketPriceUsd > 0 ? ticketPriceUsd : TICKET_PRICE_USD));
  // Integer-cent arithmetic so $100 x 1.3 is exactly 130 tickets, never 131
  // from a floating-point 130.00000000000003.
  const ticketCount = Math.ceil((prizeCents * (100 + SPONSOR_MARGIN_PCT)) / (100 * priceCents));
  const threshold = Math.ceil(prizeCents / priceCents);

  const selloutRevenue = ticketCount * priceCents;
  const sellout = splitRevenue(selloutRevenue, prizeCents);
  const thresholdRevenue = threshold * priceCents;
  const atThreshold = splitRevenue(thresholdRevenue, prizeCents);
  const selloutSponsorTotal = sellout.reimbursement + sellout.sponsorShare;
  const thresholdSponsorTotal = atThreshold.reimbursement + atThreshold.sponsorShare;

  return {
    prizeUsd: toUsd(prizeCents),
    ticketPriceUsd: toUsd(priceCents),
    marginPct: SPONSOR_MARGIN_PCT,
    ticketCount,
    threshold,
    escrowDueUsd: toUsd(prizeCents),
    selloutRevenueUsd: toUsd(selloutRevenue),
    selloutSurplusUsd: toUsd(sellout.surplus),
    selloutSponsorShareUsd: toUsd(sellout.sponsorShare),
    selloutPlatformShareUsd: toUsd(sellout.platformShare),
    selloutSponsorTotalUsd: toUsd(selloutSponsorTotal),
    selloutSponsorNetUsd: toUsd(selloutSponsorTotal - prizeCents),
    thresholdRevenueUsd: toUsd(thresholdRevenue),
    thresholdSponsorTotalUsd: toUsd(thresholdSponsorTotal),
    thresholdSponsorNetUsd: toUsd(thresholdSponsorTotal - prizeCents),
    thresholdPlatformShareUsd: toUsd(atThreshold.platformShare),
    refundEscrowBackUsd: toUsd(prizeCents),
    refundSponsorNetUsd: 0,
  };
}

// ---- Channel username -----------------------------------------------------

/**
 * Normalize user input ("@chan", "t.me/chan", "https://t.me/chan?x") to a
 * bare Telegram username, or null when it cannot be one. Telegram usernames
 * are 5-32 chars, start with a letter, then letters/digits/underscores.
 */
export function parseChannelUsername(raw: string): string | null {
  if (typeof raw !== "string") return null;
  let value = raw.trim();
  if (!value) return null;
  value = value.replace(/^https?:\/\//i, "");
  value = value.replace(/^(www\.)?(t\.me|telegram\.me|telegram\.dog)\//i, "");
  value = value.replace(/^@+/, "");
  // Drop any trailing path/query/fragment (e.g. t.me/chan/123 post links --
  // the channel is still the first segment).
  value = value.split(/[/?#\s]/)[0] ?? "";
  value = value.replace(/^@+/, "");
  return /^[A-Za-z][A-Za-z0-9_]{4,31}$/.test(value) ? value : null;
}

export function channelUrl(username: string | undefined | null): string | null {
  const parsed = username ? parseChannelUsername(username) : null;
  return parsed ? `https://t.me/${parsed}` : null;
}

// ---- Sponsor payload ------------------------------------------------------

export type SponsorStatus = "pending" | "approved" | "rejected" | "banned" | "unknown";

export function mapSponsorStatus(raw: unknown): SponsorStatus {
  const s = String(raw ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (["pending", "under_review", "submitted", "awaiting_verification", "unverified"].includes(s)) {
    return "pending";
  }
  if (["approved", "verified", "active", "accepted"].includes(s)) return "approved";
  if (["rejected", "declined", "denied"].includes(s)) return "rejected";
  if (["banned", "suspended", "blocked", "disabled"].includes(s)) return "banned";
  return "unknown";
}

export interface Sponsor {
  id?: string;
  status: SponsorStatus;
  rawStatus?: string;
  channelUsername?: string;
  channelTitle?: string;
  avatarUrl?: string;
  subscriberCount?: number;
  campaignsRun?: number;
  prizesPaidUsd?: number;
  verificationCode?: string;
  /** Reviewer/admin note (rejection reason, ban reason, ...), if exposed. */
  note?: string;
  /** Dashboard aggregates, when the backend exposes them (win over sums). */
  totalEarnedUsd?: number;
  escrowLockedUsd?: number;
  pendingShareUsd?: number;
  /** True only when the payload explicitly says a draw completed. */
  hasSuccessfulDraw?: boolean;
  verifiedAt?: number;
}

/**
 * GET /api/sponsor/me -> { sponsor | null }; POST /api/sponsor/apply ->
 * { sponsor } (or the sponsor directly). Returns null when there is no
 * sponsor yet. Defensive about aliases while the backend lands in parallel.
 */
export function normalizeSponsor(data: unknown): Sponsor | null {
  const root = asRecord(data);
  const inner = "sponsor" in root ? root.sponsor : data;
  if (inner == null) return null;
  const raw = asRecord(inner);
  if (Object.keys(raw).length === 0) return null;
  const status = mapSponsorStatus(raw.status ?? raw.state);
  const channelUsername = firstStr(raw, ["channelUsername", "channel_username", "username"]);
  // An object with neither a recognizable status nor a channel is not a
  // sponsor record (e.g. an error body) -- treat as "no sponsor".
  if (status === "unknown" && !channelUsername && raw.id == null) return null;
  return {
    id: raw.id != null ? String(raw.id) : undefined,
    status,
    rawStatus: str(raw.status),
    channelUsername: channelUsername ? (parseChannelUsername(channelUsername) ?? channelUsername.replace(/^@/, "")) : undefined,
    channelTitle: firstStr(raw, ["channelTitle", "channel_title", "title", "name"]),
    avatarUrl: firstStr(raw, ["avatarUrl", "avatar_url", "photoUrl", "imageUrl"]),
    subscriberCount: firstNum(raw, ["subscriberCount", "subscriber_count", "subscribers", "memberCount"]),
    campaignsRun: firstNum(raw, ["campaignsRun", "campaigns_run", "completedCampaigns", "campaignCount"]),
    prizesPaidUsd: firstNum(raw, ["prizesPaidUsd", "prizesPaid", "totalPrizesPaidUsd", "prizes_paid_usd"]),
    totalEarnedUsd: firstNum(raw, ["totalEarnedUsd", "earnedUsd", "totalEarningsUsd", "earningsUsd"]),
    escrowLockedUsd: firstNum(raw, ["escrowLockedUsd", "lockedEscrowUsd", "escrowHeldUsd"]),
    pendingShareUsd: firstNum(raw, ["pendingShareUsd", "pendingEarningsUsd", "sharePendingUsd"]),
    verificationCode: firstStr(raw, ["verificationCode", "verifyCode", "verification_code", "code"]),
    note: firstStr(raw, ["note", "reviewNote", "adminNote", "rejectionReason", "reason", "statusNote"]),
    hasSuccessfulDraw:
      typeof raw.hasSuccessfulDraw === "boolean"
        ? raw.hasSuccessfulDraw
        : typeof raw.firstDrawCompleted === "boolean"
          ? raw.firstDrawCompleted
          : firstNum(raw, ["successfulDraws", "completedDraws"]) != null
            ? (firstNum(raw, ["successfulDraws", "completedDraws"]) ?? 0) > 0
            : undefined,
    verifiedAt: parseEpochMs(raw.verifiedAt ?? raw.verified_at),
  };
}

/**
 * New-sponsor prize cap ($200 until the first successful draw). "Established"
 * is inferred, in order, from: an explicit successful-draw flag/count, a
 * completed campaign in the sponsor's own list, or campaignsRun/prizesPaid
 * counters when the payload exposes them. When none of those signals exist
 * (backend not exposing them yet) the cap applies -- the safe direction,
 * since the backend enforces the real cap regardless.
 */
export function sponsorPrizeCapUsd(
  sponsor: Sponsor | null | undefined,
  campaigns: SponsorCampaign[] = [],
): number {
  if (!sponsor) return NEW_SPONSOR_PRIZE_CAP_USD;
  if (sponsor.hasSuccessfulDraw) return PRIZE_MAX_USD;
  if (campaigns.some((c) => c.status === "completed")) return PRIZE_MAX_USD;
  if ((sponsor.campaignsRun ?? 0) > 0) return PRIZE_MAX_USD;
  if ((sponsor.prizesPaidUsd ?? 0) > 0) return PRIZE_MAX_USD;
  return NEW_SPONSOR_PRIZE_CAP_USD;
}

// ---- Campaign payload -----------------------------------------------------

export type CampaignStatus =
  | "pending_review"
  | "awaiting_escrow"
  | "live"
  | "paused"
  | "cancelled"
  | "completed"
  | "refunded"
  | "rejected"
  | "expired"
  | "unknown";

export function mapCampaignStatus(raw: unknown): CampaignStatus {
  const s = String(raw ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (["pending_review", "pending", "under_review", "submitted", "in_review"].includes(s)) {
    return "pending_review";
  }
  // "approved" with no escrow yet is the awaiting-escrow stage in the flow.
  if (["awaiting_escrow", "escrow_pending", "approved", "awaiting_payment"].includes(s)) {
    return "awaiting_escrow";
  }
  if (["live", "open", "active", "running", "published"].includes(s)) return "live";
  if (s === "paused") return "paused";
  if (["cancelled", "canceled", "void"].includes(s)) return "cancelled";
  if (["completed", "drawn", "finished", "ended", "sold_out", "drawing"].includes(s)) {
    return "completed";
  }
  if (s === "refunded") return "refunded";
  if (["rejected", "declined", "denied"].includes(s)) return "rejected";
  if (s === "expired") return "expired";
  return "unknown";
}

export interface CampaignStats {
  ticketsSold?: number;
  ticketsTotal?: number;
  threshold?: number;
  entries?: number;
  revenueUsd?: number;
  /** Credited or projected sponsor share/earnings, whichever is exposed. */
  sponsorShareUsd?: number;
  /** Share already credited/paid for a finished campaign. */
  earnedUsd?: number;
  /** Share earned but not yet credited (live/held). */
  pendingShareUsd?: number;
  /** Escrow currently locked for this campaign. */
  escrowLockedUsd?: number;
  endsAt?: number;
}

export interface SponsorCampaign {
  id: string;
  itemId?: string;
  title: string;
  description?: string;
  imageUrl?: string;
  prizeValueUsd?: number;
  durationDays?: number;
  category?: string;
  tags: string[];
  status: CampaignStatus;
  rawStatus?: string;
  quote?: SponsorQuote;
  escrowDueUsd?: number;
  escrowStatus?: string;
  /** Escrow deadline (awaiting_escrow expiry), if exposed. */
  escrowExpiresAt?: number;
  endsAt?: number;
  createdAt?: number;
  note?: string;
  shareLink?: string;
  /** Banned-sponsor held share, when the backend exposes it. */
  shareHeld?: boolean;
  heldShareUsd?: number;
  earnedUsd?: number;
  pendingShareUsd?: number;
  escrowLockedUsd?: number;
  stats?: CampaignStats;
}

function normalizeTags(value: unknown): string[] {
  const list = Array.isArray(value)
    ? value.map((t) => String(t))
    : typeof value === "string"
      ? value.split(",")
      : [];
  return [...new Set(list.map((t) => t.trim().replace(/^#/, "")).filter(Boolean))].slice(0, 8);
}

function normalizeStats(raw: Record<string, unknown>): CampaignStats {
  return {
    ticketsSold: firstNum(raw, ["ticketsSold", "sold", "salesCount", "ticketSales"]),
    ticketsTotal: firstNum(raw, ["ticketsTotal", "ticketCount", "totalTickets"]),
    threshold: firstNum(raw, ["threshold", "rerollThreshold"]),
    entries: firstNum(raw, ["entries", "entrants", "participants", "uniqueBuyers", "buyers"]),
    revenueUsd: firstNum(raw, ["revenueUsd", "grossUsd", "salesUsd", "revenue"]),
    sponsorShareUsd: firstNum(raw, [
      "sponsorShareUsd",
      "shareUsd",
      "earningsUsd",
      "projectedShareUsd",
      "projectedEarningsUsd",
      "sponsorEarningsUsd",
    ]),
    earnedUsd: firstNum(raw, ["earnedUsd", "paidShareUsd", "creditedShareUsd", "sharePaidUsd"]),
    pendingShareUsd: firstNum(raw, ["pendingShareUsd", "pendingEarningsUsd", "sharePendingUsd"]),
    escrowLockedUsd: firstNum(raw, ["escrowLockedUsd", "lockedEscrowUsd", "escrowHeldUsd"]),
    endsAt: parseEpochMs(raw.endsAt ?? raw.ends_at ?? raw.deadline),
  };
}

function hasStats(stats: CampaignStats): boolean {
  return Object.values(stats).some((v) => v != null);
}

/** Merge a server quote over the locally computed one (server wins). */
function normalizeQuote(rawQuote: unknown, prizeUsd: number | undefined): SponsorQuote | undefined {
  const raw = asRecord(rawQuote);
  const prize = firstNum(raw, ["prizeValueUsd", "prizeUsd", "prize"]) ?? prizeUsd;
  if (prize == null) return undefined;
  const local = quoteCampaign(prize, firstNum(raw, ["ticketPriceUsd", "ticketPrice"]) ?? TICKET_PRICE_USD);
  if (Object.keys(raw).length === 0) return local;
  return {
    ...local,
    ticketCount: firstNum(raw, ["ticketCount", "ticketsTotal", "totalTickets"]) ?? local.ticketCount,
    threshold: firstNum(raw, ["threshold", "rerollThreshold"]) ?? local.threshold,
    escrowDueUsd: firstNum(raw, ["escrowDueUsd", "escrowDue", "escrowUsd"]) ?? local.escrowDueUsd,
    selloutRevenueUsd: firstNum(raw, ["selloutRevenueUsd", "projectedRevenueUsd"]) ?? local.selloutRevenueUsd,
    selloutSponsorShareUsd:
      firstNum(raw, ["selloutSponsorShareUsd", "projectedShareUsd", "sponsorShareUsd"]) ??
      local.selloutSponsorShareUsd,
    selloutPlatformShareUsd: firstNum(raw, ["selloutPlatformShareUsd", "platformShareUsd"]) ?? local.selloutPlatformShareUsd,
  };
}

export function normalizeCampaign(data: unknown): SponsorCampaign | null {
  const root = asRecord(data);
  const inner = "campaign" in root ? root.campaign : data;
  const raw = asRecord(inner);
  if (Object.keys(raw).length === 0) return null;
  const id = raw.id ?? raw.campaignId;
  if (id == null && !str(raw.title)) return null;
  const prizeValueUsd = firstNum(raw, ["prizeValueUsd", "prizeUsd", "valueUsd", "prize"]);
  const quote = normalizeQuote(raw.quote, prizeValueUsd);
  const statsRaw = { ...raw, ...asRecord(raw.stats) };
  const stats = normalizeStats(statsRaw);
  const heldShareUsd = firstNum(raw, ["heldShareUsd", "shareHeldUsd", "heldEarningsUsd"]);
  return {
    id: id != null ? String(id) : "",
    itemId: raw.itemId != null ? String(raw.itemId) : raw.item_id != null ? String(raw.item_id) : undefined,
    title: str(raw.title) ?? "",
    description: str(raw.description),
    imageUrl: str(raw.imageUrl),
    prizeValueUsd,
    durationDays: firstNum(raw, ["durationDays", "duration_days"]),
    category: str(raw.category),
    tags: normalizeTags(raw.tags),
    status: mapCampaignStatus(raw.status ?? raw.state),
    rawStatus: str(raw.status),
    quote,
    escrowDueUsd:
      firstNum(raw, ["escrowDueUsd", "escrowAmountUsd", "escrowUsd"]) ?? quote?.escrowDueUsd ?? prizeValueUsd,
    escrowStatus: str(raw.escrowStatus),
    escrowExpiresAt: parseEpochMs(
      raw.escrowExpiresAt ?? raw.expiresAt ?? raw.escrowDeadline ?? raw.paymentDeadline,
    ),
    endsAt: parseEpochMs(raw.endsAt ?? raw.ends_at) ?? stats.endsAt,
    createdAt: parseEpochMs(raw.createdAt ?? raw.created_at),
    note: firstStr(raw, ["note", "reviewNote", "adminNote", "rejectionReason", "reason"]),
    shareLink: firstStr(raw, ["shareLink", "deepLink", "url", "link"]),
    shareHeld:
      raw.shareHeld === true || raw.share_held === true || (heldShareUsd != null && heldShareUsd > 0)
        ? true
        : undefined,
    heldShareUsd,
    earnedUsd: firstNum(raw, ["earnedUsd", "paidShareUsd", "creditedShareUsd"]) ?? stats.earnedUsd,
    pendingShareUsd:
      firstNum(raw, ["pendingShareUsd", "pendingEarningsUsd"]) ?? stats.pendingShareUsd,
    escrowLockedUsd:
      firstNum(raw, ["escrowLockedUsd", "lockedEscrowUsd", "escrowHeldUsd"]) ??
      stats.escrowLockedUsd,
    stats: hasStats(stats) ? stats : undefined,
  };
}

/** GET /api/sponsor/campaigns -> { campaigns: [...] } (bare array tolerated). */
export function normalizeCampaigns(data: unknown): SponsorCampaign[] {
  const raw = asRecord(data);
  const list = Array.isArray(raw.campaigns)
    ? raw.campaigns
    : Array.isArray(raw.items)
      ? raw.items
      : Array.isArray(data)
        ? data
        : [];
  return list
    .map(normalizeCampaign)
    .filter((c): c is SponsorCampaign => c != null);
}

/**
 * GET /api/sponsor/campaigns/:id/stats -> stats object (possibly wrapped in
 * { stats } or a full campaign). Merged over the campaign defensively:
 * defined stats fields win, everything else keeps the list payload's values.
 */
export function mergeCampaignStats(campaign: SponsorCampaign, data: unknown): SponsorCampaign {
  const root = asRecord(data);
  const inner = asRecord(root.stats ?? root.campaign ?? data);
  if (Object.keys(inner).length === 0) return campaign;
  const incoming = normalizeStats({ ...inner, ...asRecord(inner.stats) });
  const stats: CampaignStats = { ...(campaign.stats ?? {}) };
  for (const [key, value] of Object.entries(incoming)) {
    if (value != null) (stats as Record<string, unknown>)[key] = value;
  }
  const heldShareUsd =
    firstNum(inner, ["heldShareUsd", "shareHeldUsd", "heldEarningsUsd"]) ?? campaign.heldShareUsd;
  return {
    ...campaign,
    stats: hasStats(stats) ? stats : campaign.stats,
    endsAt: stats.endsAt ?? campaign.endsAt,
    escrowExpiresAt:
      parseEpochMs(inner.escrowExpiresAt ?? inner.expiresAt ?? inner.escrowDeadline) ??
      campaign.escrowExpiresAt,
    shareLink: firstStr(inner, ["shareLink", "deepLink", "url", "link"]) ?? campaign.shareLink,
    itemId: inner.itemId != null ? String(inner.itemId) : campaign.itemId,
    shareHeld:
      inner.shareHeld === true || (heldShareUsd != null && heldShareUsd > 0)
        ? true
        : campaign.shareHeld,
    heldShareUsd,
  };
}

// ---- Public item sponsor (feed/detail) ------------------------------------

export interface ItemSponsor {
  channelTitle?: string;
  username?: string;
  avatarUrl?: string;
  subscriberCount?: number;
  campaignsRun?: number;
  prizesPaidUsd?: number;
}

/** Item payload sponsor block; null for platform items / absent field. */
export function normalizeItemSponsor(value: unknown): ItemSponsor | null {
  if (value == null) return null;
  const raw = asRecord(value);
  if (Object.keys(raw).length === 0) return null;
  const usernameRaw = firstStr(raw, ["username", "channelUsername", "channel_username"]);
  const sponsor: ItemSponsor = {
    channelTitle: firstStr(raw, ["channelTitle", "channel_title", "title", "name"]),
    username: usernameRaw ? (parseChannelUsername(usernameRaw) ?? usernameRaw.replace(/^@/, "")) : undefined,
    avatarUrl: firstStr(raw, ["avatarUrl", "avatar_url", "photoUrl"]),
    subscriberCount: firstNum(raw, ["subscriberCount", "subscribers", "memberCount"]),
    campaignsRun: firstNum(raw, ["campaignsRun", "completedCampaigns", "campaignCount"]),
    prizesPaidUsd: firstNum(raw, ["prizesPaidUsd", "prizesPaid", "totalPrizesPaidUsd"]),
  };
  return sponsor.channelTitle || sponsor.username ? sponsor : null;
}

/** escrowed flag: explicit boolean wins, else escrowStatus === "locked". */
export function normalizeEscrowed(raw: Record<string, unknown>): boolean {
  if (typeof raw.escrowed === "boolean") return raw.escrowed;
  const status = str(raw.escrowStatus)?.toLowerCase();
  return status === "locked" || status === "held" || status === "funded";
}

// ---- Campaign form validation ---------------------------------------------

export interface CampaignFormInput {
  title: string;
  description: string;
  imageUrl: string;
  prizeUsd: number;
  durationDays: number;
  category: string;
  tagsRaw: string;
}

export type CampaignFormError =
  | "title"
  | "description"
  | "imageUrl"
  | "prizeRange"
  | "prizeCap"
  | "duration"
  | "category"
  | "tags";

export function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value.trim()).protocol === "https:";
  } catch {
    return false;
  }
}

export function parseTags(tagsRaw: string): string[] {
  return normalizeTags(tagsRaw);
}

/**
 * Validate the campaign request form. `capUsd` is the sponsor's current
 * prize cap (see sponsorPrizeCapUsd). Returns every failing field so the UI
 * can mark them all at once.
 */
export function validateCampaignForm(
  input: CampaignFormInput,
  capUsd: number,
): { ok: true; tags: string[] } | { ok: false; errors: CampaignFormError[] } {
  const errors: CampaignFormError[] = [];
  const title = input.title.trim();
  if (title.length < 3 || title.length > 100) errors.push("title");
  if (input.description.trim().length > 1000) errors.push("description");
  const imageUrl = input.imageUrl.trim();
  if (imageUrl && (!isHttpsUrl(imageUrl) || /^https:\/\/(www\.)?(t|telegram)\.me([/?#]|$)/i.test(imageUrl)))
    errors.push("imageUrl");
  if (!Number.isFinite(input.prizeUsd) || input.prizeUsd < PRIZE_MIN_USD || input.prizeUsd > PRIZE_MAX_USD) {
    errors.push("prizeRange");
  } else if (input.prizeUsd > capUsd) {
    errors.push("prizeCap");
  }
  if (
    !Number.isInteger(input.durationDays) ||
    input.durationDays < DURATION_MIN_DAYS ||
    input.durationDays > DURATION_MAX_DAYS
  ) {
    errors.push("duration");
  }
  if (input.category.trim().length > 40) errors.push("category");
  const tags = parseTags(input.tagsRaw);
  if (tags.some((t) => t.length > 24) || input.tagsRaw.split(",").filter((t) => t.trim()).length > 8) {
    errors.push("tags");
  }
  return errors.length === 0 ? { ok: true, tags } : { ok: false, errors };
}

export type EscrowFormError = "receipt" | "note" | "balance";

export function validateManualEscrow(receiptReference: string, note: string): EscrowFormError[] {
  const errors: EscrowFormError[] = [];
  const receipt = receiptReference.trim();
  if (!receipt || receipt.length > 120) errors.push("receipt");
  if (note.trim().length > 500) errors.push("note");
  return errors;
}

export function canPayEscrowFromWallet(balanceUsd: number | null, dueUsd: number): boolean {
  return balanceUsd != null && Number.isFinite(balanceUsd) && balanceUsd + 1e-9 >= dueUsd;
}

// ---- Share kit --------------------------------------------------------------

/**
 * Campaign deep link: the backend-provided link when present (https only),
 * else a bot startapp link carrying the item id (App handles item_<id>),
 * else the plain bot link.
 */
export function campaignDeepLink(campaign: Pick<SponsorCampaign, "shareLink" | "itemId" | "id">): string {
  if (campaign.shareLink && isHttpsUrl(campaign.shareLink)) return campaign.shareLink;
  const itemId = campaign.itemId ?? campaign.id;
  if (itemId) {
    return `https://t.me/${SPONSOR_BOT_USERNAME}?startapp=item_${encodeURIComponent(itemId)}`;
  }
  return `https://t.me/${SPONSOR_BOT_USERNAME}`;
}

/**
 * Ready-to-post channel announcement in both languages (the share kit
 * offers EN and FA copy buttons regardless of UI language, so both texts
 * are built here rather than from the per-language dictionary).
 */
export function channelPostText(
  lang: "en" | "fa",
  campaign: { title: string; prizeValueUsd?: number },
  link: string,
): string {
  const prize = campaign.prizeValueUsd != null ? `$${campaign.prizeValueUsd.toFixed(2)}` : "";
  if (lang === "fa") {
    return [
      `🎟 قرعه‌کشی جدید: ${campaign.title}`,
      prize ? `جایزه: ${prize} — مبلغ جایزه از قبل نزد پلتفرم سپرده شده است.` : "مبلغ جایزه از قبل نزد پلتفرم سپرده شده است.",
      "بلیت شما فقط ۱ دلار است و برنده با قرعه‌کشی شفاف و قابل بررسی انتخاب می‌شود.",
      `شرکت کنید: ${link}`,
    ].join("\n");
  }
  return [
    `🎟 New raffle: ${campaign.title}`,
    prize
      ? `Prize: ${prize} — the prize money is already held in escrow by the platform.`
      : "The prize money is already held in escrow by the platform.",
    "Tickets are $1 and the winner is picked in a verifiable draw.",
    `Enter here: ${link}`,
  ].join("\n");
}

/** Projected sponsor share at the campaign's current sales (dashboard). */
export function projectedShareUsd(campaign: SponsorCampaign): number | undefined {
  if (campaign.stats?.sponsorShareUsd != null) return campaign.stats.sponsorShareUsd;
  const sold = campaign.stats?.ticketsSold;
  const prize = campaign.prizeValueUsd ?? campaign.quote?.prizeUsd;
  if (sold == null || prize == null) return undefined;
  const price = campaign.quote?.ticketPriceUsd ?? TICKET_PRICE_USD;
  const threshold = campaign.quote?.threshold ?? quoteCampaign(prize, price).threshold;
  if (sold < threshold) return 0;
  const { sponsorShare } = splitRevenue(toCents(sold * price), toCents(prize));
  return toUsd(sponsorShare);
}

// ---- Public sponsor profile (GET /api/sponsors/:username) ------------------

export interface PublicSponsorProfile {
  channelTitle?: string;
  username?: string;
  avatarUrl?: string;
  subscriberCount?: number;
  campaignsRun?: number;
  prizesPaidUsd?: number;
  campaigns: SponsorCampaign[];
}

/**
 * Public profile payload, normalized defensively while the endpoint lands:
 * { sponsor|profile: {...}, campaigns|items: [...] }, a bare sponsor object
 * with a nested campaigns list, or stats nested under `stats`. Returns null
 * when the body carries no sponsor identity at all (error bodies, junk) so
 * the screen can fall back to the item payload summary.
 */
export function normalizeSponsorProfile(
  data: unknown,
  fallbackUsername?: string,
): PublicSponsorProfile | null {
  const root = asRecord(data);
  const inner = asRecord(root.sponsor ?? root.profile ?? data);
  const stats = asRecord(inner.stats ?? root.stats);
  const merged = { ...stats, ...inner };
  const summary = normalizeItemSponsor(merged);
  const campaignsRaw =
    root.campaigns ?? root.items ?? inner.campaigns ?? inner.items ?? stats.campaigns;
  const campaigns = normalizeCampaigns(
    Array.isArray(campaignsRaw) ? campaignsRaw : { campaigns: campaignsRaw },
  );
  const username =
    summary?.username ??
    (fallbackUsername ? (parseChannelUsername(fallbackUsername) ?? undefined) : undefined);
  if (!summary && !username && campaigns.length === 0) return null;
  return {
    channelTitle: summary?.channelTitle,
    username,
    avatarUrl: summary?.avatarUrl,
    subscriberCount: summary?.subscriberCount,
    campaignsRun: summary?.campaignsRun ?? (campaigns.length > 0 ? campaigns.length : undefined),
    prizesPaidUsd: summary?.prizesPaidUsd,
    campaigns,
  };
}

/** Profile-shaped view of an item payload summary (404/501 degradation). */
export function sponsorProfileFromSummary(
  summary: ItemSponsor | null | undefined,
  username?: string,
): PublicSponsorProfile {
  return {
    channelTitle: summary?.channelTitle,
    username:
      summary?.username ??
      (username ? (parseChannelUsername(username) ?? username.replace(/^@/, "")) : undefined),
    avatarUrl: summary?.avatarUrl,
    subscriberCount: summary?.subscriberCount,
    campaignsRun: summary?.campaignsRun,
    prizesPaidUsd: summary?.prizesPaidUsd,
    campaigns: [],
  };
}

/** Fill gaps in a fetched profile from the item summary (never overwrite). */
export function mergeSponsorProfile(
  profile: PublicSponsorProfile,
  summary: ItemSponsor | null | undefined,
): PublicSponsorProfile {
  if (!summary) return profile;
  return {
    channelTitle: profile.channelTitle ?? summary.channelTitle,
    username: profile.username ?? summary.username,
    avatarUrl: profile.avatarUrl ?? summary.avatarUrl,
    subscriberCount: profile.subscriberCount ?? summary.subscriberCount,
    campaignsRun: profile.campaignsRun ?? summary.campaignsRun,
    prizesPaidUsd: profile.prizesPaidUsd ?? summary.prizesPaidUsd,
    campaigns: profile.campaigns,
  };
}

// ---- Dashboard: sales progress + earnings summary ---------------------------

export interface CampaignSalesProgress {
  sold: number;
  total: number;
  threshold?: number;
  /** sold/total, 0-100. */
  soldPct: number;
  /** sold/threshold, 0-100 (100 once the draw threshold is met). */
  thresholdPct?: number;
  /** Threshold position along the sold/total bar, 0-100 (the tick). */
  thresholdTickPct?: number;
  thresholdMet: boolean;
  /** Tickets still needed to reach the threshold (0 when met/unknown). */
  toThreshold: number;
}

const clampPct = (n: number) => Math.min(100, Math.max(0, n));

/** Pure sales-progress math; null when sold/total are not exposed yet. */
export function campaignSalesProgress(
  campaign: SponsorCampaign,
): CampaignSalesProgress | null {
  const sold = campaign.stats?.ticketsSold;
  const total = campaign.stats?.ticketsTotal ?? campaign.quote?.ticketCount;
  if (sold == null || total == null || total <= 0 || !Number.isFinite(sold)) return null;
  const safeSold = Math.max(0, sold);
  const threshold = campaign.stats?.threshold ?? campaign.quote?.threshold;
  const hasThreshold = threshold != null && threshold > 0;
  return {
    sold: safeSold,
    total,
    threshold: hasThreshold ? threshold : undefined,
    soldPct: clampPct((safeSold / total) * 100),
    thresholdPct: hasThreshold ? clampPct((safeSold / threshold) * 100) : undefined,
    thresholdTickPct: hasThreshold ? clampPct((threshold / total) * 100) : undefined,
    thresholdMet: hasThreshold ? safeSold >= threshold : false,
    toThreshold: hasThreshold ? Math.max(0, threshold - safeSold) : 0,
  };
}

export interface SponsorEarningsSummary {
  /** Credited share from finished campaigns. */
  totalEarnedUsd: number;
  /** Escrow currently locked behind live/paused campaigns. */
  escrowLockedUsd: number;
  /** Share projected/held but not yet credited. */
  pendingShareUsd: number;
}

const roundUsd = (n: number) => Math.round(n * 100) / 100;
const nonNeg = (n: number | undefined) => (n != null && Number.isFinite(n) ? Math.max(0, n) : 0);

/**
 * Dashboard earnings summary. Backend aggregates on the sponsor record win
 * when exposed; otherwise each figure is summed defensively from campaigns:
 * earned = finished campaigns' credited/projected share (held part excluded),
 * escrow locked = live/paused campaigns' locked escrow (or escrow due),
 * pending = live/paused projected share + held share. Awaiting-escrow
 * campaigns lock nothing yet (not deposited); refunded/cancelled return
 * escrow, so they contribute to neither locked nor pending.
 */
export function sponsorEarningsSummary(
  campaigns: SponsorCampaign[],
  sponsor?: Pick<Sponsor, "totalEarnedUsd" | "escrowLockedUsd" | "pendingShareUsd"> | null,
): SponsorEarningsSummary {
  let earned = 0;
  let locked = 0;
  let pending = 0;
  for (const campaign of campaigns) {
    const held = nonNeg(campaign.heldShareUsd);
    if (campaign.status === "completed") {
      const share =
        campaign.earnedUsd ?? campaign.stats?.earnedUsd ?? projectedShareUsd(campaign);
      earned += Math.max(0, nonNeg(share) - (campaign.earnedUsd != null ? 0 : held));
      pending += campaign.pendingShareUsd ?? campaign.stats?.pendingShareUsd ?? held;
    } else if (campaign.status === "live" || campaign.status === "paused") {
      locked += nonNeg(
        campaign.escrowLockedUsd ??
          campaign.stats?.escrowLockedUsd ??
          campaign.escrowDueUsd ??
          campaign.prizeValueUsd,
      );
      pending +=
        campaign.pendingShareUsd ??
        campaign.stats?.pendingShareUsd ??
        Math.max(held, nonNeg(projectedShareUsd(campaign)));
    } else if (held > 0 || campaign.shareHeld) {
      pending += campaign.pendingShareUsd ?? held;
    }
  }
  return {
    totalEarnedUsd: roundUsd(sponsor?.totalEarnedUsd ?? earned),
    escrowLockedUsd: roundUsd(sponsor?.escrowLockedUsd ?? locked),
    pendingShareUsd: roundUsd(sponsor?.pendingShareUsd ?? pending),
  };
}

// ---- Share kit copy variants -------------------------------------------------

export type ShareVariantKind = "short" | "prize" | "deadline";

export interface ShareVariant {
  kind: ShareVariantKind;
  text: string;
}

/**
 * Three ready-to-post variants per language: short, prize-focused (the
 * original channel post), and deadline-urgency. `now` is injectable so the
 * urgency copy is deterministic in tests; without an endsAt the deadline
 * variant stays honest ("before it closes", no invented date).
 */
export function channelPostVariants(
  lang: "en" | "fa",
  campaign: {
    title: string;
    prizeValueUsd?: number;
    endsAt?: number;
    stats?: { ticketsSold?: number; ticketsTotal?: number };
  },
  link: string,
  now: number = Date.now(),
): ShareVariant[] {
  const prize = campaign.prizeValueUsd != null ? `$${campaign.prizeValueUsd.toFixed(2)}` : "";
  const sold = campaign.stats?.ticketsSold;
  const total = campaign.stats?.ticketsTotal;
  const left = sold != null && total != null ? Math.max(0, total - sold) : undefined;
  const daysLeft =
    campaign.endsAt != null ? Math.ceil((campaign.endsAt - now) / 86_400_000) : undefined;
  const faNum = (n: number) => String(n).replace(/[0-9]/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[Number(d)]);

  if (lang === "fa") {
    const short = [
      `🎟 ${campaign.title}${prize ? ` — جایزه ${prize}` : ""}`,
      `بلیت ۱ دلاری، جایزه سپرده‌شده نزد پلتفرم: ${link}`,
    ].join("\n");
    const deadlineLines = [
      daysLeft != null && daysLeft <= 0
        ? `⏳ آخرین فرصت: ${campaign.title} امروز تمام می‌شود!`
        : daysLeft === 1
          ? `⏳ فقط ۱ روز مانده: ${campaign.title}`
          : daysLeft != null
            ? `⏳ فقط ${faNum(daysLeft)} روز مانده: ${campaign.title}`
            : `⏳ پیش از پایان شرکت کنید: ${campaign.title}`,
    ];
    if (prize) deadlineLines.push(`جایزه ${prize} از قبل نزد پلتفرم سپرده شده است.`);
    if (left != null && left > 0) deadlineLines.push(`فقط ${faNum(left)} بلیت باقی مانده است.`);
    deadlineLines.push(`همین حالا بلیت بگیرید: ${link}`);
    return [
      { kind: "short", text: short },
      { kind: "prize", text: channelPostText("fa", campaign, link) },
      { kind: "deadline", text: deadlineLines.join("\n") },
    ];
  }

  const short = [
    `🎟 ${campaign.title}${prize ? ` — ${prize} prize` : ""}`,
    `$1 tickets, prize held in escrow: ${link}`,
  ].join("\n");
  const deadlineLines = [
    daysLeft != null && daysLeft <= 0
      ? `⏳ Last chance: ${campaign.title} ends today!`
      : daysLeft === 1
        ? `⏳ Only 1 day left: ${campaign.title}`
        : daysLeft != null
          ? `⏳ Only ${daysLeft} days left: ${campaign.title}`
          : `⏳ Enter before it closes: ${campaign.title}`,
  ];
  if (prize) deadlineLines.push(`The ${prize} prize is already held in escrow by the platform.`);
  if (left != null && left > 0) deadlineLines.push(`Only ${left} tickets left.`);
  deadlineLines.push(`Grab your $1 ticket now: ${link}`);
  return [
    { kind: "short", text: short },
    { kind: "prize", text: channelPostText("en", campaign, link) },
    { kind: "deadline", text: deadlineLines.join("\n") },
  ];
}
