// Shape of one notification language. Each language lives in its own file.
export type Language = "en" | "fa";

export interface LocalizedText {
  title: string;
  body: string;
}

export type LocalizedNotification = Record<Language, LocalizedText>;

export interface RefundText {
  title: string;
  bodyPrefix: string;
  bodySuffix: string;
}

interface NoteParams {
  note?: string | null;
}
interface TitleParams {
  title: string;
}

export interface NotificationTemplateParams {
  draw_won: { ticketNumber: number; title: string; valueUsd: number };
  draw_completed: { title: string; ticketNumber: number };
  draw_rerolled: { title: string; ticketNumber: number };
  draw_starting: TitleParams;
  draw_refunded_watcher: TitleParams;
  // Fan-out body is prefix + per-buyer ticket count + suffix, built in SQL;
  // see refundNotificationText below.
  topup_confirmed: { amountUsd: number };
  topup_confirmed_rial: { amountRial: string; amountUsd: number };
  topup_rejected: NoteParams;
  withdrawal_paid: { amountUsd: number };
  withdrawal_paid_rial: { amountRial: string };
  withdrawal_rejected: { amountUsd: number } & NoteParams;
  withdrawal_rejected_rial: { amountUsd: number } & NoteParams;
  kyc_approved: Record<string, never>;
  kyc_rejected: NoteParams;
  referral_bonus: { amountUsd: number };
  referral_free_ticket: Record<string, never>;
  admin_adjustment_credit: { amountUsd: number; reason: string; balanceUsd: number };
  admin_adjustment_debit: { amountUsd: number; reason: string; balanceUsd: number };
  account_suspended: { reason?: string | null };
  account_restored: Record<string, never>;
  watchlist_ending_soon: TitleParams;
  watchlist_almost_full: { title: string; ticketsSold: number; rerollThreshold: number };
  sponsor_approved: Record<string, never>;
  sponsor_rejected: { note: string };
  sponsor_banned: { note: string };
  sponsor_unbanned: Record<string, never>;
  sponsor_channel_verified: { reverify: boolean };
  sponsor_reverify_required: Record<string, never>;
  campaign_approved: { title: string; escrowDueUsd: number; escrowExpiryHours: number };
  campaign_rejected: { title: string; note: string };
  campaign_escrow_rejected: { title: string; note: string };
  campaign_voided: { title: string; note: string };
  campaign_cancelled: TitleParams;
  sponsor_claim_request: { channel: string; requester: string };
  sponsor_claim_buttons: Record<string, never>;
  sponsor_claim_decided: { channel: string; approved: boolean };
  sponsor_claim_result: { result: "approved" | "declined" | "gone" | "blocked" };
  campaign_paused: TitleParams;
  campaign_resumed: TitleParams;
  campaign_live: { title: string; escrowUsd: number };
  campaign_refunded: { title: string; prizeUsd: number };
  campaign_share_held_refund: TitleParams;
  campaign_settled: { title: string; reimbursementUsd: number; sponsorShareUsd: number };
  campaign_share_held_settled: TitleParams;
  campaign_escrow_expired: TitleParams;
  campaign_share_released: TitleParams;
}

export type NotificationTemplateKey = keyof NotificationTemplateParams;

export type Templates = {
  [K in NotificationTemplateKey]: (params: NotificationTemplateParams[K]) => LocalizedText;
};

export interface LanguagePack {
  code: Language;
  /** The ten digit glyphs, 0-9, used for counts built in SQL. */
  digits: string;
  templates: Templates;
  refund: (title: string, reason: "threshold" | "voided") => RefundText;
}
