// Sponsor campaign economics, input validation, channel parsing and lifecycle
// helpers. Pure logic only: no DB imports, no I/O. All money math is done in
// integer cents so quotes/settlements never drift on float rounding; USD
// inputs must therefore be exact to the cent (validateCampaignInput enforces
// this for user input, quote/settle throw RangeError on anything else).
//
// Model: a sponsor escrows the prize value (+ listing fee). Tickets sell at a
// fixed price; ticketCount is sized for prize + marginPct, thresholdTicketCount
// is the break-even point where revenue covers the prize. At settlement the
// sponsor is reimbursed up to the prize from revenue, and any surplus above
// the prize is split shareBps to the sponsor (floored to the cent) with the
// remainder to the platform.

import { randomInt } from "node:crypto";
import { normalizeSlug, normalizeTags } from "./discovery";

/** t.me / telegram.me links are pages, not images. */
export function isTelegramPageUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
    return host === "t.me" || host === "telegram.me";
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Economics settings
// ---------------------------------------------------------------------------

export interface SponsorEconomicsSettings {
  /** Whole percent margin over the prize used to size ticketCount, e.g. 30. */
  marginPct: number;
  /** Sponsor share of surplus in basis points, e.g. 5000 = 50%. */
  shareBps: number;
  minPrizeUsd: number;
  maxPrizeUsd: number;
  /** Prize cap until a sponsor has one successfully drawn campaign. */
  newSponsorMaxPrizeUsd: number;
  /** Campaigns per week until a sponsor has one successfully drawn campaign. */
  newSponsorWeeklyCap: number;
  weeklyCap: number;
  minDurationDays: number;
  maxDurationDays: number;
  /** Hours a campaign may sit in awaiting_escrow before it expires. */
  escrowExpiryHours: number;
  listingFeeUsd: number;
}

export const DEFAULT_SPONSOR_ECONOMICS: Readonly<SponsorEconomicsSettings> = Object.freeze({
  marginPct: 30,
  shareBps: 5000,
  minPrizeUsd: 10,
  maxPrizeUsd: 1000,
  newSponsorMaxPrizeUsd: 200,
  newSponsorWeeklyCap: 2,
  weeklyCap: 5,
  minDurationDays: 1,
  maxDurationDays: 14,
  escrowExpiryHours: 72,
  listingFeeUsd: 0,
});

export interface SponsorTier {
  hasSuccessfulDraw: boolean;
}

export interface SponsorCaps {
  maxPrizeUsd: number;
  weeklyCap: number;
}

/** Prize/weekly caps for a sponsor tier; new sponsors are capped tighter. */
export function sponsorCaps(
  economics: Readonly<SponsorEconomicsSettings>,
  hasSuccessfulDraw: boolean,
): SponsorCaps {
  if (hasSuccessfulDraw) {
    return { maxPrizeUsd: economics.maxPrizeUsd, weeklyCap: economics.weeklyCap };
  }
  return {
    // Guard against inconsistent settings: never above the global max.
    maxPrizeUsd: Math.min(economics.newSponsorMaxPrizeUsd, economics.maxPrizeUsd),
    weeklyCap: economics.newSponsorWeeklyCap,
  };
}

// ---------------------------------------------------------------------------
// Money helpers (integer cents)
// ---------------------------------------------------------------------------

/** USD -> integer cents; throws unless finite and exact to the cent. */
function toCentsExact(usd: number, field: string): number {
  if (typeof usd !== "number" || !Number.isFinite(usd)) {
    throw new RangeError(`${field} must be a finite number`);
  }
  const cents = Math.round(usd * 100);
  if (Math.abs(usd * 100 - cents) > 1e-4) {
    throw new RangeError(`${field} must be exact to the cent`);
  }
  return cents;
}

function fromCents(cents: number): number {
  return cents / 100;
}

/** ceil(a / b) for positive integers, without float division rounding. */
function ceilDiv(a: number, b: number): number {
  return Math.floor((a + b - 1) / b);
}

function assertShareBps(shareBps: number): void {
  if (!Number.isInteger(shareBps) || shareBps < 0 || shareBps > 10_000) {
    throw new RangeError("shareBps must be an integer between 0 and 10000");
  }
}

interface SettlementCents {
  reimbursementCents: number;
  sponsorShareCents: number;
  platformShareCents: number;
  surplusCents: number;
}

/** Core split: reimburse up to prize, sponsor gets shareBps of surplus floored to the cent. */
function settleCents(prizeCents: number, revenueCents: number, shareBps: number): SettlementCents {
  const reimbursementCents = Math.min(revenueCents, prizeCents);
  const surplusCents = Math.max(0, revenueCents - prizeCents);
  const sponsorShareCents = Math.floor((surplusCents * shareBps) / 10_000);
  return {
    reimbursementCents,
    sponsorShareCents,
    platformShareCents: surplusCents - sponsorShareCents,
    surplusCents,
  };
}

// ---------------------------------------------------------------------------
// Settlement
// ---------------------------------------------------------------------------

export interface SettleCampaignMathInput {
  prizeValueUsd: number;
  revenueUsd: number;
  shareBps: number;
  listingFeeUsd?: number;
}

export interface SettleCampaignMathResult {
  reimbursementUsd: number;
  sponsorShareUsd: number;
  platformShareUsd: number;
  surplusUsd: number;
  /** reimbursement + sponsorShare - prize - listingFee. */
  sponsorNetUsd: number;
}

export function settleCampaignMath(input: SettleCampaignMathInput): SettleCampaignMathResult {
  const prizeCents = toCentsExact(input.prizeValueUsd, "prizeValueUsd");
  const revenueCents = toCentsExact(input.revenueUsd, "revenueUsd");
  const feeCents = toCentsExact(input.listingFeeUsd ?? 0, "listingFeeUsd");
  assertShareBps(input.shareBps);
  if (prizeCents <= 0) throw new RangeError("prizeValueUsd must be positive");
  if (revenueCents < 0) throw new RangeError("revenueUsd must not be negative");
  if (feeCents < 0) throw new RangeError("listingFeeUsd must not be negative");

  const s = settleCents(prizeCents, revenueCents, input.shareBps);
  return {
    reimbursementUsd: fromCents(s.reimbursementCents),
    sponsorShareUsd: fromCents(s.sponsorShareCents),
    platformShareUsd: fromCents(s.platformShareCents),
    surplusUsd: fromCents(s.surplusCents),
    sponsorNetUsd: fromCents(s.reimbursementCents + s.sponsorShareCents - prizeCents - feeCents),
  };
}

// ---------------------------------------------------------------------------
// Quote
// ---------------------------------------------------------------------------

export interface CampaignProjection {
  ticketCount: number;
  revenueUsd: number;
  reimbursementUsd: number;
  surplusUsd: number;
  sponsorShareUsd: number;
  platformShareUsd: number;
  /** reimbursement + sponsorShare - prize - listingFee. */
  sponsorNetUsd: number;
}

export interface CampaignQuote {
  prizeValueUsd: number;
  ticketPriceUsd: number;
  listingFeeUsd: number;
  marginPct: number;
  shareBps: number;
  sponsorSharePct: number;
  /** Total tickets: ceil(prize * (1 + marginPct/100) / ticketPrice). */
  ticketCount: number;
  /** Break-even tickets: ceil(prize / ticketPrice); below this the draw refunds. */
  thresholdTicketCount: number;
  /** Prize + listing fee, due into escrow up front. */
  escrowDueUsd: number;
  /** Sellout figures (same numbers as projections.sellout). */
  selloutRevenueUsd: number;
  reimbursementUsd: number;
  surplusUsd: number;
  sponsorShareUsd: number;
  platformShareUsd: number;
  projections: {
    sellout: CampaignProjection;
    atThreshold: CampaignProjection;
  };
}

export interface QuoteCampaignInput {
  prizeValueUsd: number;
  ticketPriceUsd: number;
  economics?: Readonly<SponsorEconomicsSettings>;
}

export function quoteCampaign(input: QuoteCampaignInput): CampaignQuote {
  const economics = input.economics ?? DEFAULT_SPONSOR_ECONOMICS;
  const prizeCents = toCentsExact(input.prizeValueUsd, "prizeValueUsd");
  const ticketCents = toCentsExact(input.ticketPriceUsd, "ticketPriceUsd");
  const feeCents = toCentsExact(economics.listingFeeUsd, "listingFeeUsd");
  assertShareBps(economics.shareBps);
  if (prizeCents <= 0) throw new RangeError("prizeValueUsd must be positive");
  if (ticketCents <= 0) throw new RangeError("ticketPriceUsd must be positive");
  if (feeCents < 0) throw new RangeError("listingFeeUsd must not be negative");
  if (!Number.isInteger(economics.marginPct) || economics.marginPct < 0) {
    throw new RangeError("marginPct must be a non-negative whole percent");
  }

  // Same semantics as economics.deriveTicketCount / requiredTicketCount, but
  // in exact integer cents: e.g. $100 prize, 30% margin, $1 tickets -> 130
  // tickets, threshold ceil(100/1) = 100 (not 77).
  const ticketCount = ceilDiv(prizeCents * (100 + economics.marginPct), 100 * ticketCents);
  const thresholdTicketCount = ceilDiv(prizeCents, ticketCents);

  const project = (tickets: number): CampaignProjection => {
    const revenueCents = tickets * ticketCents;
    const s = settleCents(prizeCents, revenueCents, economics.shareBps);
    return {
      ticketCount: tickets,
      revenueUsd: fromCents(revenueCents),
      reimbursementUsd: fromCents(s.reimbursementCents),
      surplusUsd: fromCents(s.surplusCents),
      sponsorShareUsd: fromCents(s.sponsorShareCents),
      platformShareUsd: fromCents(s.platformShareCents),
      sponsorNetUsd: fromCents(s.reimbursementCents + s.sponsorShareCents - prizeCents - feeCents),
    };
  };

  const sellout = project(ticketCount);
  return {
    prizeValueUsd: fromCents(prizeCents),
    ticketPriceUsd: fromCents(ticketCents),
    listingFeeUsd: fromCents(feeCents),
    marginPct: economics.marginPct,
    shareBps: economics.shareBps,
    sponsorSharePct: economics.shareBps / 100,
    ticketCount,
    thresholdTicketCount,
    escrowDueUsd: fromCents(prizeCents + feeCents),
    selloutRevenueUsd: sellout.revenueUsd,
    reimbursementUsd: sellout.reimbursementUsd,
    surplusUsd: sellout.surplusUsd,
    sponsorShareUsd: sellout.sponsorShareUsd,
    platformShareUsd: sellout.platformShareUsd,
    projections: { sellout, atThreshold: project(thresholdTicketCount) },
  };
}

// ---------------------------------------------------------------------------
// Telegram channel parsing
// ---------------------------------------------------------------------------

export interface ParsedChannel {
  /** Username as entered (case preserved, no leading @). */
  username: string;
  url: string;
}

const USERNAME_RE = /^[A-Za-z][A-Za-z0-9_]{4,31}$/;
// t.me service paths that are not channel usernames.
const RESERVED_USERNAMES = new Set([
  "addemoji",
  "addstickers",
  "addtheme",
  "auth",
  "confirmphone",
  "iv",
  "joinchat",
  "login",
  "proxy",
  "setlanguage",
  "share",
  "socks",
]);
// [scheme://][www.]t.me/<segment>[/][?query|#fragment]
const TME_URL_RE = /^(?:https?:\/\/)?(?:www\.)?t\.me\/([^/?#]+)\/?(?:[?#].*)?$/i;

/**
 * Parse a Telegram channel reference: "@username", "username",
 * "t.me/username" or "https://t.me/username" (trailing slash/query allowed).
 * Invite links (t.me/+..., joinchat), reserved t.me paths and non-t.me URLs
 * are rejected. Returns null on anything unrecognised.
 */
export function parseChannelInput(raw: unknown): ParsedChannel | null {
  if (typeof raw !== "string") return null;
  const input = raw.trim();
  if (!input) return null;

  let candidate: string;
  if (input.startsWith("@")) {
    candidate = input.slice(1);
  } else if (input.includes("/") || input.includes(".")) {
    const match = TME_URL_RE.exec(input);
    if (!match?.[1]) return null;
    candidate = match[1];
  } else {
    candidate = input;
  }

  if (!USERNAME_RE.test(candidate)) return null;
  if (RESERVED_USERNAMES.has(candidate.toLowerCase())) return null;
  return { username: candidate, url: `https://t.me/${candidate}` };
}

// ---------------------------------------------------------------------------
// Campaign input validation
// ---------------------------------------------------------------------------

export interface ValidatedCampaignInput {
  title: string;
  description: string;
  imageUrl: string | null;
  prizeValueUsd: number;
  durationDays: number;
  /** Normalised ISO timestamp, or null to start as soon as escrow lands. */
  startsAt: string | null;
  category: string | null;
  tags: string[];
}

export type ValidateCampaignInputResult =
  { ok: true; value: ValidatedCampaignInput } | { ok: false; error: string; field: string };

const MAX_STARTS_AT_DAYS = 30;
const ISO_WITH_TZ_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(Z|[+-]\d{2}:?\d{2})$/;

/** Strict ISO timestamp with timezone; rejects rollovers like 2026-02-30. */
function parseIsoTimestamp(raw: string): Date | null {
  const m = ISO_WITH_TZ_RE.exec(raw);
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m;
  const year = Number(y);
  const month = Number(mo);
  const day = Number(d);
  if (month < 1 || month > 12) return null;
  if (Number(h) > 23 || Number(mi) > 59 || Number(s ?? 0) > 59) return null;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day < 1 || day > daysInMonth) return null;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date;
}

function isCentsExact(usd: number): boolean {
  return Math.abs(usd * 100 - Math.round(usd * 100)) <= 1e-4;
}

/**
 * Validate a create-campaign body against economics + the sponsor's tier.
 * `now` is injectable for tests. Unknown fields are ignored.
 */
export function validateCampaignInput(
  body: unknown,
  economics: Readonly<SponsorEconomicsSettings>,
  sponsorTier: SponsorTier,
  now: Date = new Date(),
): ValidateCampaignInputResult {
  const fail = (error: string, field: string): ValidateCampaignInputResult => ({
    ok: false,
    error,
    field,
  });

  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return fail("invalid_body", "body");
  }
  const b = body as Record<string, unknown>;

  const title = typeof b.title === "string" ? b.title.trim() : "";
  if (title.length < 1 || title.length > 200) return fail("invalid_title", "title");

  let description = "";
  if (b.description !== undefined && b.description !== null) {
    if (typeof b.description !== "string" || b.description.trim().length > 5000) {
      return fail("invalid_description", "description");
    }
    description = b.description.trim();
  }

  let imageUrl: string | null = null;
  if (b.imageUrl !== undefined && b.imageUrl !== null && b.imageUrl !== "") {
    if (typeof b.imageUrl !== "string" || b.imageUrl.trim().length > 2048) {
      return fail("invalid_image_url", "imageUrl");
    }
    let parsed: URL;
    try {
      parsed = new URL(b.imageUrl.trim());
    } catch {
      return fail("invalid_image_url", "imageUrl");
    }
    if (parsed.protocol !== "https:" || !parsed.hostname || parsed.username || parsed.password) {
      return fail("invalid_image_url", "imageUrl");
    }
    if (isTelegramPageUrl(parsed.href)) {
      return fail("invalid_image_url", "imageUrl");
    }
    imageUrl = b.imageUrl.trim();
  }

  const prize = b.prizeValueUsd;
  if (
    typeof prize !== "number" ||
    !Number.isFinite(prize) ||
    !isCentsExact(prize) ||
    prize < economics.minPrizeUsd ||
    prize > economics.maxPrizeUsd
  ) {
    return fail("invalid_prize_value", "prizeValueUsd");
  }
  const caps = sponsorCaps(economics, sponsorTier?.hasSuccessfulDraw === true);
  if (prize > caps.maxPrizeUsd) {
    return fail("sponsor_prize_cap_exceeded", "prizeValueUsd");
  }

  const durationDays = b.durationDays;
  if (
    typeof durationDays !== "number" ||
    !Number.isInteger(durationDays) ||
    durationDays < economics.minDurationDays ||
    durationDays > economics.maxDurationDays
  ) {
    return fail("invalid_duration", "durationDays");
  }

  let startsAt: string | null = null;
  if (b.startsAt !== undefined && b.startsAt !== null && b.startsAt !== "") {
    if (typeof b.startsAt !== "string") return fail("invalid_starts_at", "startsAt");
    const parsed = parseIsoTimestamp(b.startsAt.trim());
    if (!parsed) return fail("invalid_starts_at", "startsAt");
    const deltaMs = parsed.getTime() - now.getTime();
    if (deltaMs <= 0 || deltaMs > MAX_STARTS_AT_DAYS * 24 * 60 * 60 * 1000) {
      return fail("invalid_starts_at", "startsAt");
    }
    startsAt = parsed.toISOString();
  }

  let category: string | null = null;
  if (b.category !== undefined && b.category !== null && b.category !== "") {
    category = normalizeSlug(b.category);
    if (!category) return fail("invalid_category", "category");
  }

  const tags = normalizeTags(b.tags);
  if (!tags) return fail("invalid_tags", "tags");

  return {
    ok: true,
    value: {
      title,
      description,
      imageUrl,
      prizeValueUsd: Math.round(prize * 100) / 100,
      durationDays,
      startsAt,
      category,
      tags,
    },
  };
}

// ---------------------------------------------------------------------------
// Statuses + campaign lifecycle
// ---------------------------------------------------------------------------

// Plan/migration values; keep in sync with the DB status checks.
export const SPONSOR_STATUSES = ["pending", "verified", "rejected", "banned"] as const;
export type SponsorStatus = (typeof SPONSOR_STATUSES)[number];

export const CAMPAIGN_STATUSES = [
  "pending_review",
  "awaiting_escrow",
  "rejected",
  "cancelled",
  "expired",
  "live",
  "settled",
  "refunded",
  "voided",
] as const;
export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number];

export const CAMPAIGN_TRANSITIONS: Readonly<Record<CampaignStatus, readonly CampaignStatus[]>> = {
  // Admin approval moves a campaign to awaiting_escrow (economics snapshot
  // taken then); the sponsor may withdraw before that.
  pending_review: ["awaiting_escrow", "rejected", "cancelled"],
  // Escrow locked -> live; unfunded escrow expires after escrowExpiryHours.
  awaiting_escrow: ["live", "cancelled", "expired"],
  // settled = drawn at/above threshold and paid out; refunded = below
  // threshold, tickets refunded; voided = admin void of a live campaign.
  live: ["settled", "refunded", "voided"],
  rejected: [],
  cancelled: [],
  expired: [],
  settled: [],
  refunded: [],
  voided: [],
};

/** True only for a listed forward transition; unknown/self transitions are false. */
export function canTransitionCampaign(from: string, to: string): boolean {
  const allowed = CAMPAIGN_TRANSITIONS[from as CampaignStatus];
  return allowed !== undefined && (allowed as readonly string[]).includes(to);
}

// ---------------------------------------------------------------------------
// Channel verification code
// ---------------------------------------------------------------------------

// Unambiguous alphabet: no 0/O, 1/I/L lookalikes.
export const VERIFICATION_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const VERIFICATION_CODE_PATTERN = new RegExp(`^RAFFLE-[${VERIFICATION_CODE_ALPHABET}]{6}$`);

/** e.g. "RAFFLE-K7QX2M" — sponsor posts this in their channel to prove ownership. */
export function generateVerificationCode(): string {
  let suffix = "";
  for (let i = 0; i < 6; i++) {
    suffix += VERIFICATION_CODE_ALPHABET[randomInt(VERIFICATION_CODE_ALPHABET.length)];
  }
  return `RAFFLE-${suffix}`;
}
