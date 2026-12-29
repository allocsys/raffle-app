// E4 sponsor polish: pure campaign templates, analytics math, share-kit
// builders. No @/lib imports (unit-testable standalone). Templates are
// presets only — creating from one still goes through the existing
// POST /campaigns validation/caps/review/escrow; no economics change here.
import {
  channelPostDeepLink,
  renderChannelPost,
  type ChannelPostLanguage,
} from "../../queues/channelPosts";

// Miniapp default caps (apps/miniapp/src/lib/sponsor.ts); backend caps are
// settings-driven and remain the authority at campaign creation/approval.
export const TEMPLATE_CAPS = {
  minPrizeUsd: 10,
  maxPrizeUsd: 1000,
  newSponsorMaxPrizeUsd: 200,
  minDurationDays: 1,
  maxDurationDays: 14,
} as const;

export interface CampaignTemplate {
  id: string;
  /** Miniapp i18n key under sponsor.* for the localized template name. */
  nameKey: string;
  name: string;
  description: string;
  prizeValueUsd: number;
  durationDays: number;
  suggestedTitle: string;
  category: string;
  tags: string[];
  /** Prize above the new-sponsor cap: needs a first successful draw. */
  requiresEstablishedSponsor: boolean;
}

export const CAMPAIGN_TEMPLATES: CampaignTemplate[] = [
  {
    id: "starter",
    nameKey: "templateStarter",
    name: "Starter",
    description: "Small first raffle to build trust with your channel.",
    prizeValueUsd: 50,
    durationDays: 3,
    suggestedTitle: "$50 channel raffle",
    category: "giveaway",
    tags: ["raffle", "giveaway"],
    requiresEstablishedSponsor: false,
  },
  {
    id: "standard",
    nameKey: "templateGrowth",
    name: "Standard",
    description: "A week-long raffle at the new-sponsor prize cap.",
    prizeValueUsd: 200,
    durationDays: 7,
    suggestedTitle: "$200 weekly raffle",
    category: "giveaway",
    tags: ["raffle", "weekly"],
    requiresEstablishedSponsor: false,
  },
  {
    id: "headline",
    nameKey: "templateHeadline",
    name: "Headline",
    description: "Maximum-prize, two-week headline raffle for established sponsors.",
    prizeValueUsd: 1000,
    durationDays: 14,
    suggestedTitle: "$1,000 headline raffle",
    category: "giveaway",
    tags: ["raffle", "headline"],
    requiresEstablishedSponsor: true,
  },
];

export function templateWithinCaps(template: CampaignTemplate): boolean {
  return (
    template.prizeValueUsd >= TEMPLATE_CAPS.minPrizeUsd &&
    template.prizeValueUsd <= TEMPLATE_CAPS.maxPrizeUsd &&
    Number.isInteger(template.durationDays) &&
    template.durationDays >= TEMPLATE_CAPS.minDurationDays &&
    template.durationDays <= TEMPLATE_CAPS.maxDurationDays
  );
}

// ---- analytics ----

export interface TicketsPerDay {
  date: string; // UTC YYYY-MM-DD
  tickets: number;
}

export interface AnalyticsInput {
  campaignStatus: string;
  views: number;
  ticketsSold: number;
  ticketsPerDay: TicketsPerDay[];
  revenueUsd: number;
  thresholdTicketCount: number;
  ticketPriceUsd: number;
  projectedReimbursementUsd: number;
  projectedSponsorShareUsd: number;
}

/** Earnings stay hidden until the campaign is approved (escrow/live/settled). */
export function earningsHiddenForStatus(campaignStatus: string): boolean {
  return !["awaiting_escrow", "live", "settled", "refunded", "voided"].includes(campaignStatus);
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function buildAnalytics(input: AnalyticsInput) {
  const earningsHidden = earningsHiddenForStatus(input.campaignStatus);
  const saleDays = input.ticketsPerDay.length;
  const thresholdRevenueUsd = round2(input.thresholdTicketCount * input.ticketPriceUsd);
  return {
    views: input.views,
    ticketsSold: input.ticketsSold,
    ticketsPerDay: input.ticketsPerDay,
    // Average over days that actually had sales (0 when none).
    averageTicketsPerDay: saleDays > 0 ? round2(input.ticketsSold / saleDays) : 0,
    conversion: input.views > 0 ? round2((input.ticketsSold / input.views) * 10000) / 10000 : null,
    revenueUsd: round2(input.revenueUsd),
    thresholdTicketCount: input.thresholdTicketCount,
    revenueVsThresholdUsd: round2(input.revenueUsd - thresholdRevenueUsd),
    revenueVsThreshold: {
      tickets: input.ticketsSold - input.thresholdTicketCount,
      usd: round2(input.revenueUsd - thresholdRevenueUsd),
      thresholdRevenueUsd,
      pctOfThreshold:
        input.thresholdTicketCount > 0
          ? round2((input.ticketsSold / input.thresholdTicketCount) * 10000) / 10000
          : null,
    },
    projectedReimbursementUsd: earningsHidden ? null : round2(input.projectedReimbursementUsd),
    projectedSponsorShareUsd: earningsHidden ? null : round2(input.projectedSponsorShareUsd),
    earningsHidden,
  };
}

// ---- share kit ----

export interface ShareKitInput {
  itemId: string;
  botUsername?: string | null;
  title: string;
  prizeValueUsd: number;
  ticketPriceUsd: number | null;
  endsAt: Date | string | null;
  channelName: string | null;
}

/**
 * Manual share kit (no auto-posting): deep link, ready-to-paste EN/FA post
 * text (link included, unlike channel posts where it rides the button),
 * and the data the miniapp needs to render a share image on canvas.
 */
export function buildShareKit(input: ShareKitInput) {
  const shareLink = channelPostDeepLink(input.botUsername, input.itemId);
  const postText = (language: ChannelPostLanguage) => {
    const text = renderChannelPost("live", language, {
      title: input.title,
      prizeValueUsd: input.prizeValueUsd,
      ticketPriceUsd: input.ticketPriceUsd,
      endsAt: input.endsAt,
      channelName: input.channelName,
    });
    return `${text.title}\n${text.body}\n${shareLink}`;
  };
  return {
    shareLink,
    postText: { en: postText("en"), fa: postText("fa") },
    shareImage: {
      title: input.title,
      prizeValueUsd: input.prizeValueUsd,
      ticketPriceUsd: input.ticketPriceUsd,
      endsAt: input.endsAt ? new Date(input.endsAt).getTime() : null,
      channelName: input.channelName,
    },
  };
}
