// Raffle Hub E4/E7 sponsor polish -- pure logic for campaign templates,
// the share kit (post text + share-image model), sponsor analytics, and
// channel-post opt-in state. No React/DOM: screens/SponsorPolish.tsx owns
// fetching/rendering/canvas; this module owns defensive normalizers so
// junk/missing backend fields never crash the hub. Economics are reused
// from lib/sponsor.ts (quoteCampaign + caps), never duplicated.
import {
  campaignDeepLink, channelPostText, DURATION_MAX_DAYS, DURATION_MIN_DAYS,
  isHttpsUrl, parseEpochMs, PRIZE_MAX_USD, PRIZE_MIN_USD, quoteCampaign,
  TICKET_PRICE_USD, type SponsorCampaign, type SponsorEconomics, type SponsorQuote,
} from "./sponsor";
import type { Language } from "./i18n/types";

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>) : {};
}
function numOrUndef(value: unknown): number | undefined {
  if (value == null || value === "") return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}
function nonNegOrNull(value: unknown): number | null {
  const n = numOrUndef(value);
  return n == null ? null : Math.max(0, n);
}
function str(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

// ---- Campaign templates ---------------------------------------------------
// GET /api/sponsor/campaign-templates -> { templates: [{id, nameKey?,
// prizeValueUsd, durationDays, category?, tags?}] }. Picking one only
// prefills the form; submit still goes through validation/review/escrow.

export interface CampaignTemplate {
  id: string;
  /** i18n key under sponsor.* (e.g. "templateStarter"); unknown -> generic. */
  nameKey?: string;
  prizeValueUsd: number;
  durationDays: number;
  category?: string;
  tags: string[];
}

/** Local fallback so the picker works without the endpoint. Every preset
 * respects the absolute caps AND the $200 new-sponsor cap. */
export const FALLBACK_TEMPLATES: CampaignTemplate[] = [
  { id: "weekend", nameKey: "templateWeekend", prizeValueUsd: 50, durationDays: 2, tags: [] },
  { id: "starter", nameKey: "templateStarter", prizeValueUsd: 25, durationDays: 3, tags: [] },
  { id: "growth", nameKey: "templateGrowth", prizeValueUsd: 100, durationDays: 7, tags: [] },
  { id: "headline", nameKey: "templateHeadline", prizeValueUsd: 200, durationDays: 10, tags: [] },
];

function normalizeTemplateTags(value: unknown): string[] {
  const list = Array.isArray(value) ? value.map((t) => String(t))
    : typeof value === "string" ? value.split(",") : [];
  return [...new Set(list.map((t) => t.trim().replace(/^#/, ""))
    .filter((t) => t && t.length <= 24))].slice(0, 8);
}

/** Defensive parse: prize outside $10-$1000 drops the entry (never silently
 * repriced), duration clamps into 1-14, ids dedupe. Above-cap templates are
 * kept so the UI can show them disabled with the cap note. */
export function normalizeTemplates(data: unknown): CampaignTemplate[] {
  const root = asRecord(data);
  const list = Array.isArray(root.templates) ? root.templates : Array.isArray(data) ? data : [];
  const seen = new Set<string>();
  const out: CampaignTemplate[] = [];
  for (const entry of list) {
    const raw = asRecord(entry);
    const prize = numOrUndef(raw.prizeValueUsd ?? raw.prizeUsd ?? raw.prize);
    if (prize == null || prize < PRIZE_MIN_USD || prize > PRIZE_MAX_USD) continue;
    const id = str(raw.id) ?? `template-${out.length + 1}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const duration = numOrUndef(raw.durationDays ?? raw.duration_days);
    const category = str(raw.category);
    out.push({
      id, nameKey: str(raw.nameKey ?? raw.name_key), prizeValueUsd: prize,
      durationDays: Math.round(clamp(duration ?? 7, DURATION_MIN_DAYS, DURATION_MAX_DAYS)),
      category: category && category.length <= 40 ? category : undefined,
      tags: normalizeTemplateTags(raw.tags),
    });
    if (out.length >= 12) break;
  }
  return out;
}

/** Server templates when usable, otherwise the local fallback presets. */
export function resolveTemplates(data: unknown): CampaignTemplate[] {
  const parsed = normalizeTemplates(data);
  return parsed.length > 0 ? parsed : FALLBACK_TEMPLATES.map((t) => ({ ...t, tags: [...t.tags] }));
}

export function templateWithinCap(template: CampaignTemplate, capUsd: number): boolean {
  return template.prizeValueUsd <= capUsd;
}

/** Ticket count/threshold a template implies. Ticket price is platform-set
 * (economics.ticketPriceUsd); a template never sets price. */
export function templateQuote(
  template: CampaignTemplate,
  economics: Pick<SponsorEconomics, "ticketPriceUsd" | "marginPct" | "shareBps" | "listingFeeUsd">,
): SponsorQuote {
  return quoteCampaign(template.prizeValueUsd, economics.ticketPriceUsd, economics);
}

export interface TemplateFormPrefill {
  prizeInput: string;
  durationDays: number;
  /** Only set when the template carries one; the form keeps its value otherwise. */
  category?: string;
  tagsRaw?: string;
}

/** Map a template onto CampaignForm state. Title/description untouched. */
export function templateFormPrefill(template: CampaignTemplate): TemplateFormPrefill {
  return {
    prizeInput: String(template.prizeValueUsd), durationDays: template.durationDays,
    category: template.category,
    tagsRaw: template.tags.length > 0 ? template.tags.join(", ") : undefined,
  };
}

// ---- Share kit --------------------------------------------------------------
// GET /api/sponsor/campaigns/:id/share-kit -> { shareLink, postText: {en, fa},
// shareImage: {title, prizeValueUsd, ticketPriceUsd, endsAt, channelName} }.
// Falls back to locally built values (deep link + channel posts from
// lib/sponsor.ts) so the kit works without the endpoint. Nothing posts
// anywhere; sharing happens only on sponsor tap.

export interface ShareImageModel {
  title: string;
  prizeValueUsd?: number;
  ticketPriceUsd: number;
  /** Epoch ms. */
  endsAt?: number;
  channelName?: string;
}
export interface ShareKit {
  shareLink: string;
  postText: Record<Language, string>;
  shareImage: ShareImageModel;
  /** True when the server supplied post texts (vs local fallback copy). */
  fromServer: boolean;
}
type ShareKitCampaign = Pick<SponsorCampaign,
  "id" | "itemId" | "shareLink" | "title" | "prizeValueUsd" | "endsAt" | "quote">;

/** A server post text is used only when it carries the link and (when known)
 * the prize; otherwise the local channel post is used, so a copied post can
 * never silently drop the entry link or prize amount. */
function usablePostText(serverText: string | undefined, lang: Language,
  campaign: ShareKitCampaign, link: string): { text: string; fromServer: boolean } {
  if (serverText && serverText.includes(link)) {
    const prize = campaign.prizeValueUsd;
    const prizeShown = prize == null || serverText.includes(`$${prize}`)
      || serverText.includes(`$${prize.toFixed(2)}`) || serverText.includes(String(prize));
    if (prizeShown) return { text: serverText, fromServer: true };
  }
  return { text: channelPostText(lang, campaign, link), fromServer: false };
}

export function normalizeShareKit(data: unknown, campaign: ShareKitCampaign,
  channelName?: string): ShareKit {
  const root = asRecord(data);
  const inner = asRecord(root.shareKit ?? root.share_kit ?? data);
  const serverLink = str(inner.shareLink ?? inner.deepLink ?? inner.url);
  const shareLink = serverLink && isHttpsUrl(serverLink) ? serverLink : campaignDeepLink(campaign);
  const postRaw = asRecord(inner.postText ?? inner.post_text);
  const en = usablePostText(str(postRaw.en), "en", campaign, shareLink);
  const fa = usablePostText(str(postRaw.fa), "fa", campaign, shareLink);
  const img = asRecord(inner.shareImage ?? inner.share_image);
  const ticketPrice = numOrUndef(img.ticketPriceUsd ?? img.ticketPrice);
  return {
    shareLink, postText: { en: en.text, fa: fa.text },
    fromServer: en.fromServer || fa.fromServer,
    shareImage: {
      title: str(img.title) ?? campaign.title,
      prizeValueUsd: numOrUndef(img.prizeValueUsd ?? img.prizeUsd) ?? campaign.prizeValueUsd,
      ticketPriceUsd: ticketPrice != null && ticketPrice > 0
        ? ticketPrice : (campaign.quote?.ticketPriceUsd ?? TICKET_PRICE_USD),
      endsAt: parseEpochMs(img.endsAt ?? img.ends_at) ?? campaign.endsAt,
      channelName: str(img.channelName ?? img.channel_name) ?? channelName,
    },
  };
}

export interface ShareImageLines {
  title: string;
  /** "$100.00", or "" when the prize is unknown. */
  prizeText: string;
  ticketText: string;
  /** Locale-formatted end date, or "" when unknown/invalid. */
  endsText: string;
  channelText: string;
}

/** Pure formatting for the canvas share image (1200x630 in the screen). */
export function shareImageLines(model: ShareImageModel, lang: Language,
  timeZone?: string): ShareImageLines {
  let endsText = "";
  if (model.endsAt != null && Number.isFinite(model.endsAt) && model.endsAt > 0) {
    try {
      endsText = new Intl.DateTimeFormat(lang === "fa" ? "fa-IR" : "en-US", {
        dateStyle: "medium", ...(timeZone ? { timeZone } : {}),
      }).format(new Date(model.endsAt));
    } catch { endsText = ""; }
  }
  return {
    title: model.title,
    prizeText: model.prizeValueUsd != null ? `$${model.prizeValueUsd.toFixed(2)}` : "",
    ticketText: `$${model.ticketPriceUsd.toFixed(2)}`,
    endsText, channelText: model.channelName ?? "",
  };
}

export function shareImageFileName(title: string): string {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "").slice(0, 40);
  return `raffle-campaign${slug ? `-${slug}` : ""}.png`;
}

// ---- Sponsor analytics --------------------------------------------------------
// GET /api/sponsor/campaigns/:id/analytics -> { views, ticketsSold,
// ticketsPerDay: [{date, tickets}], avgTicketsPerDay, conversion, revenueUsd,
// thresholdTicketCount, revenueVsThresholdUsd, projectedReimbursementUsd,
// projectedSponsorShareUsd, earningsHidden }. Read-only, own campaigns only
// (endpoint enforces; hub renders it only inside the sponsor's own cards).

export interface TicketsPerDay { date: string; tickets: number }
export interface CampaignAnalytics {
  views: number | null;
  ticketsSold: number | null;
  ticketsPerDay: TicketsPerDay[];
  avgTicketsPerDay: number | null;
  /** Percent (12.5 means 12.5%); null when it cannot be known. */
  conversionPct: number | null;
  revenueUsd: number | null;
  thresholdTicketCount: number | null;
  /** Signed USD delta: revenue minus threshold revenue. */
  revenueVsThresholdUsd: number | null;
  /** 0-100 progress toward the draw threshold. */
  thresholdProgressPct: number | null;
  projectedReimbursementUsd: number | null;
  projectedSponsorShareUsd: number | null;
  /** Earnings figures withheld; engagement figures still show. */
  earningsHidden: boolean;
}

function normalizeTicketsPerDay(value: unknown): TicketsPerDay[] {
  if (!Array.isArray(value)) return [];
  const byDate = new Map<string, number>();
  for (const entry of value) {
    const raw = asRecord(entry);
    const date = str(raw.date ?? raw.day);
    const tickets = nonNegOrNull(raw.tickets ?? raw.count ?? raw.sold);
    if (!date || tickets == null || Number.isNaN(Date.parse(date))) continue;
    byDate.set(date, tickets);
  }
  return [...byDate.entries()].map(([date, tickets]) => ({ date, tickets }))
    .sort((a, b) => a.date.localeCompare(b.date)).slice(-31);
}

/** Conversion arrives as a fraction (0.125) or a percent (12.5) depending on
 * backend vintage; values <= 1 read as fractions. Missing conversion is
 * derived from ticketsSold/views; null (never NaN) when views are 0/unknown. */
function normalizeConversionPct(rawConversion: unknown, views: number | null,
  ticketsSold: number | null): number | null {
  const c = numOrUndef(rawConversion);
  if (c != null && c >= 0) return clamp(c <= 1 ? c * 100 : c, 0, 1000);
  if (views != null && views > 0 && ticketsSold != null) {
    return clamp((ticketsSold / views) * 100, 0, 1000);
  }
  return null;
}

/** Null when the payload carries nothing usable (error body / junk). */
export function normalizeAnalytics(data: unknown): CampaignAnalytics | null {
  const root = asRecord(data);
  const inner = asRecord(root.analytics ?? data);
  if (Object.keys(inner).length === 0) return null;
  const views = nonNegOrNull(inner.views ?? inner.viewCount);
  const ticketsSold = nonNegOrNull(inner.ticketsSold ?? inner.sold);
  const ticketsPerDay = normalizeTicketsPerDay(inner.ticketsPerDay ?? inner.dailyTickets);
  const serverAvg = nonNegOrNull(inner.avgTicketsPerDay ?? inner.averageTicketsPerDay);
  const avgTicketsPerDay = serverAvg ?? (ticketsPerDay.length > 0
    ? ticketsPerDay.reduce((sum, d) => sum + d.tickets, 0) / ticketsPerDay.length : null);
  const earningsHidden = inner.earningsHidden === true || inner.earnings_hidden === true;
  // Hidden earnings are dropped from the model entirely, so no render path
  // can accidentally show them.
  const revenueUsd = earningsHidden ? null : nonNegOrNull(inner.revenueUsd ?? inner.revenue);
  const thresholdTicketCount = nonNegOrNull(
    inner.thresholdTicketCount ?? inner.threshold ?? inner.rerollThreshold);
  const deltaRaw = numOrUndef(inner.revenueVsThresholdUsd ?? inner.revenueVsThreshold);
  const revenueVsThresholdUsd = earningsHidden || deltaRaw == null ? null : deltaRaw;
  let thresholdProgressPct: number | null = null;
  if (ticketsSold != null && thresholdTicketCount != null && thresholdTicketCount > 0) {
    thresholdProgressPct = clamp((ticketsSold / thresholdTicketCount) * 100, 0, 100);
  } else if (revenueUsd != null && revenueVsThresholdUsd != null) {
    const thresholdRevenue = revenueUsd - revenueVsThresholdUsd;
    if (thresholdRevenue > 0) {
      thresholdProgressPct = clamp((revenueUsd / thresholdRevenue) * 100, 0, 100);
    }
  }
  if (views == null && ticketsSold == null && ticketsPerDay.length === 0 && !earningsHidden) {
    return null;
  }
  return {
    views, ticketsSold, ticketsPerDay, avgTicketsPerDay,
    conversionPct: normalizeConversionPct(inner.conversion ?? inner.conversionRate, views, ticketsSold),
    revenueUsd, thresholdTicketCount, revenueVsThresholdUsd, thresholdProgressPct,
    projectedReimbursementUsd: earningsHidden ? null
      : nonNegOrNull(inner.projectedReimbursementUsd ?? inner.reimbursementUsd),
    projectedSponsorShareUsd: earningsHidden ? null
      : nonNegOrNull(inner.projectedSponsorShareUsd ?? inner.projectedShareUsd),
    earningsHidden,
  };
}

/** Bar heights (0-100% of the busiest day) for the tickets/day mini bars. */
export function ticketsPerDayBarPcts(series: TicketsPerDay[]): number[] {
  const max = series.reduce((m, d) => Math.max(m, d.tickets), 0);
  return max <= 0 ? series.map(() => 0) : series.map((d) => clamp((d.tickets / max) * 100, 0, 100));
}

// ---- Channel posts opt-in (E7) -------------------------------------------------
// GET/PUT /api/sponsor/campaigns/:id/channel-posts ->
// { optIn, language: 'en'|'fa', botAdminVerified }. Default OFF; the bot posts
// live / ending-soon / sold-out / winner / refund updates only after explicit
// opt-in and only while it is a channel admin.

export interface ChannelPostsState {
  optIn: boolean;
  language: Language;
  botAdminVerified: boolean;
}
export const DEFAULT_CHANNEL_POSTS: ChannelPostsState = {
  optIn: false, language: "en", botAdminVerified: false,
};

export function normalizeChannelPosts(data: unknown,
  defaultLanguage: Language = "en"): ChannelPostsState {
  const root = asRecord(data);
  const inner = asRecord(root.channelPosts ?? root.channel_posts ?? data);
  return {
    optIn: inner.optIn === true || inner.opt_in === true,
    language: inner.language === "fa" || inner.language === "en" ? inner.language : defaultLanguage,
    botAdminVerified: inner.botAdminVerified === true || inner.bot_admin_verified === true,
  };
}

/** Apply a sponsor change. A fresh opt-in requires verified bot-admin;
 * turning OFF is always allowed, and a language change never silently
 * opts an already-on campaign out. */
export function nextChannelPostsState(state: ChannelPostsState,
  patch: Partial<Pick<ChannelPostsState, "optIn" | "language">>): ChannelPostsState {
  const next = { ...state, ...patch };
  if (patch.optIn === true && !state.optIn && !state.botAdminVerified) next.optIn = false;
  return next;
}

export function channelPostsPayload(state: Pick<ChannelPostsState, "optIn" | "language">):
  { optIn: boolean; language: Language } {
  return { optIn: state.optIn, language: state.language };
}
