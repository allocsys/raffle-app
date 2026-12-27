import { describe, expect, it } from "vitest";
import {
  effectiveLanguage,
  faDigits,
  formatRial,
  formatUsd,
  isLanguage,
  notificationText,
  refundNotificationText,
  seedLanguageFromCode,
  type LocalizedNotification,
} from "./i18n";

const FA = /[\u0600-\u06FF]/;

describe("language seeding / effective language", () => {
  it("seeds fa from fa* Telegram codes only", () => {
    expect(seedLanguageFromCode("fa")).toBe("fa");
    expect(seedLanguageFromCode("fa-IR")).toBe("fa");
    expect(seedLanguageFromCode("FA")).toBe("fa");
    expect(seedLanguageFromCode("en")).toBeNull();
    expect(seedLanguageFromCode("ar")).toBeNull();
    expect(seedLanguageFromCode(null)).toBeNull();
    expect(seedLanguageFromCode(undefined)).toBeNull();
    expect(seedLanguageFromCode("")).toBeNull();
  });
  it("defaults unset/unknown to en", () => {
    expect(effectiveLanguage("fa")).toBe("fa");
    expect(effectiveLanguage("en")).toBe("en");
    expect(effectiveLanguage(null)).toBe("en");
    expect(effectiveLanguage("de")).toBe("en");
    expect(isLanguage("fa")).toBe(true);
    expect(isLanguage("FA")).toBe(false);
    expect(isLanguage(1)).toBe(false);
  });
});

describe("fa digit / money formatting (exact amounts)", () => {
  it("converts digits only", () => {
    expect(faDigits("0123456789")).toBe("۰۱۲۳۴۵۶۷۸۹");
    expect(faDigits("abc")).toBe("abc");
  });
  it("USD keeps exact cents", () => {
    expect(formatUsd("en", 12.5)).toBe("$12.50");
    expect(formatUsd("fa", 12.5)).toBe("$۱۲٫۵۰");
    expect(formatUsd("fa", 0.01)).toBe("$۰٫۰۱");
    expect(formatUsd("fa", 1000)).toBe("$۱۰۰۰٫۰۰");
  });
  it("rial groups in fa, raw in en", () => {
    expect(formatRial("en", "1000000")).toBe("1000000 rial");
    expect(formatRial("fa", "1000000")).toBe("۱٬۰۰۰٬۰۰۰ ریال");
    expect(formatRial("fa", 500)).toBe("۵۰۰ ریال");
  });
});

// Every notification family: en must stay byte-identical to the
// pre-localization strings; fa must be real Persian with Persian digits
// and untranslated item titles / notes.
const CASES: [string, LocalizedNotification, string, string][] = [
  [
    "draw_won",
    notificationText("draw_won", { ticketNumber: 7, title: "iPhone", valueUsd: 100 }),
    "You won!",
    'Your ticket #7 won "iPhone" ($100.00 credited to your wallet).',
  ],
  [
    "draw_completed",
    notificationText("draw_completed", { title: "iPhone", ticketNumber: 7 }),
    "Draw completed",
    'The draw for "iPhone" is complete. Winning ticket: #7.',
  ],
  [
    "draw_rerolled",
    notificationText("draw_rerolled", { title: "iPhone", ticketNumber: 7 }),
    "Draw completed (reroll pool)",
    'The draw for "iPhone" is complete. Winning ticket: #7.',
  ],
  [
    "topup_confirmed",
    notificationText("topup_confirmed", { amountUsd: 25 }),
    "Top-up confirmed",
    "Your wallet was credited $25.00.",
  ],
  [
    "topup_confirmed_rial",
    notificationText("topup_confirmed_rial", { amountRial: "1000000", amountUsd: 2.5 }),
    "Top-up confirmed",
    "Your 1000000 rial top-up was confirmed and your wallet was credited $2.50 at the locked rate.",
  ],
  [
    "topup_rejected note",
    notificationText("topup_rejected", { note: "blurry receipt" }),
    "Top-up not approved",
    "Your manual top-up was not approved: blurry receipt",
  ],
  [
    "topup_rejected",
    notificationText("topup_rejected", { note: null }),
    "Top-up not approved",
    "Your manual top-up was not approved.",
  ],
  [
    "withdrawal_paid",
    notificationText("withdrawal_paid", { amountUsd: 40 }),
    "Withdrawal paid",
    "Your $40.00 withdrawal has been paid.",
  ],
  [
    "withdrawal_paid_rial",
    notificationText("withdrawal_paid_rial", { amountRial: "500000" }),
    "Withdrawal paid",
    "Your 500000 rial withdrawal has been paid.",
  ],
  [
    "withdrawal_rejected",
    notificationText("withdrawal_rejected", { amountUsd: 40, note: "bad address" }),
    "Withdrawal rejected",
    "Your withdrawal was rejected and $40.00 was returned to your wallet. bad address",
  ],
  [
    "withdrawal_rejected_rial",
    notificationText("withdrawal_rejected_rial", { amountUsd: 40, note: null }),
    "Withdrawal rejected",
    "Your rial withdrawal was rejected and $40.00 was returned to your wallet.",
  ],
  [
    "kyc_approved",
    notificationText("kyc_approved", {}),
    "KYC verified",
    "Your identity verification was approved.",
  ],
  [
    "kyc_rejected",
    notificationText("kyc_rejected", { note: "expired" }),
    "KYC not approved",
    "Your identity verification was not approved. expired",
  ],
  [
    "referral_bonus",
    notificationText("referral_bonus", { amountUsd: 1 }),
    "Referral bonus",
    "You earned a $1.00 referral bonus.",
  ],
  [
    "admin_adjustment_credit",
    notificationText("admin_adjustment_credit", { amountUsd: 5, reason: "promo", balanceUsd: 15 }),
    "Balance adjusted",
    "An admin credited $5.00 to your wallet. Reason: promo. New balance: $15.00.",
  ],
  [
    "admin_adjustment_debit",
    notificationText("admin_adjustment_debit", { amountUsd: 5, reason: "fix", balanceUsd: 5 }),
    "Balance adjusted",
    "An admin debited $5.00 from your wallet. Reason: fix. New balance: $5.00.",
  ],
  [
    "account_suspended",
    notificationText("account_suspended", { reason: "abuse" }),
    "Account suspended",
    "Your account has been suspended. Ticket purchases, top-ups, and withdrawals are disabled. Reason: abuse.",
  ],
  [
    "account_restored",
    notificationText("account_restored", {}),
    "Account restored",
    "Your account suspension has been lifted.",
  ],
  [
    "watchlist_ending_soon",
    notificationText("watchlist_ending_soon", { title: "iPhone" }),
    "Ending soon",
    '"iPhone" on your watchlist ends within the hour.',
  ],
  [
    "watchlist_almost_full",
    notificationText("watchlist_almost_full", {
      title: "iPhone",
      ticketsSold: 90,
      rerollThreshold: 100,
    }),
    "Almost full",
    '"iPhone" on your watchlist is almost full (90/100 tickets needed).',
  ],
  [
    "sponsor_approved",
    notificationText("sponsor_approved", {}),
    "Sponsor approved",
    "Your channel is verified. You can now request campaigns.",
  ],
  [
    "sponsor_rejected",
    notificationText("sponsor_rejected", { note: "no channel" }),
    "Sponsor application rejected",
    "Your sponsor application was rejected: no channel",
  ],
  [
    "sponsor_banned",
    notificationText("sponsor_banned", { note: "spam" }),
    "Sponsor account banned",
    "Your sponsor account was banned: spam. Live campaigns continue and escrow stays protected.",
  ],
  [
    "sponsor_unbanned",
    notificationText("sponsor_unbanned", {}),
    "Sponsor account restored",
    "Your sponsor account has been restored.",
  ],
  [
    "sponsor_channel_verified",
    notificationText("sponsor_channel_verified", { reverify: false }),
    "Channel verified",
    "We confirmed you admin your channel. Your sponsor application is now in manual review.",
  ],
  [
    "sponsor_channel_verified reverify",
    notificationText("sponsor_channel_verified", { reverify: true }),
    "Channel verified",
    "Your channel re-verification is complete.",
  ],
  [
    "sponsor_reverify_required",
    notificationText("sponsor_reverify_required", {}),
    "Channel re-verification needed",
    "Our bot was removed from your channel. Live campaigns continue as normal; please re-verify your channel before creating a new campaign.",
  ],
  [
    "campaign_approved",
    notificationText("campaign_approved", {
      title: "Giveaway",
      escrowDueUsd: 100,
      escrowExpiryHours: 72,
    }),
    "Campaign approved",
    '"Giveaway" was approved. Please fund the $100.00 escrow within 72 hours to go live.',
  ],
  [
    "campaign_rejected",
    notificationText("campaign_rejected", { title: "Giveaway", note: "unclear prize" }),
    "Campaign rejected",
    '"Giveaway" was rejected: unclear prize. You can edit and resubmit as a new request.',
  ],
  [
    "campaign_escrow_rejected",
    notificationText("campaign_escrow_rejected", { title: "Giveaway", note: "wrong amount" }),
    "Escrow receipt rejected",
    'Your escrow receipt for "Giveaway" was rejected: wrong amount. The campaign is still awaiting escrow.',
  ],
  [
    "campaign_voided",
    notificationText("campaign_voided", { title: "Giveaway", note: "fraud" }),
    "Campaign voided",
    '"Giveaway" was voided by the platform (fraud). Buyers were refunded; escrow is held pending review.',
  ],
  [
    "campaign_cancelled",
    notificationText("campaign_cancelled", { title: "Giveaway" }),
    "Campaign cancelled",
    '"Giveaway" was cancelled before launch and your escrow was released in full.',
  ],
  [
    "campaign_paused",
    notificationText("campaign_paused", { title: "Giveaway" }),
    "Campaign paused",
    '"Giveaway" was paused by the platform. Sales are halted; the deadline is unchanged.',
  ],
  [
    "campaign_resumed",
    notificationText("campaign_resumed", { title: "Giveaway" }),
    "Campaign resumed",
    '"Giveaway" was resumed by the platform.',
  ],
  [
    "campaign_live",
    notificationText("campaign_live", { title: "Giveaway", escrowUsd: 100 }),
    "Campaign live",
    '"Giveaway" is live. Escrow of $100.00 is locked and the prize is guaranteed to the winner.',
  ],
  [
    "campaign_refunded",
    notificationText("campaign_refunded", { title: "Giveaway", prizeUsd: 100 }),
    "Campaign refunded",
    '"Giveaway" did not reach its threshold. Buyers were refunded and your $100.00 escrow was returned in full.',
  ],
  [
    "campaign_share_held_refund",
    notificationText("campaign_share_held_refund", { title: "Giveaway" }),
    "Campaign escrow held",
    '"Giveaway" did not reach its threshold. Buyer refunds are done; your escrow is held pending admin review.',
  ],
  [
    "campaign_settled",
    notificationText("campaign_settled", {
      title: "Giveaway",
      reimbursementUsd: 100,
      sponsorShareUsd: 15,
    }),
    "Campaign settled",
    '"Giveaway" drew a winner. You were reimbursed $100.00 plus a $15.00 revenue share.',
  ],
  [
    "campaign_share_held_settled",
    notificationText("campaign_share_held_settled", { title: "Giveaway" }),
    "Campaign earnings held",
    '"Giveaway" drew a winner (prize paid from escrow). Your reimbursement/share is held pending admin review.',
  ],
  [
    "campaign_escrow_expired",
    notificationText("campaign_escrow_expired", { title: "Giveaway" }),
    "Campaign expired",
    '"Giveaway" expired because escrow was not paid in time. No money was moved; you can submit a new campaign.',
  ],
  [
    "campaign_share_released",
    notificationText("campaign_share_released", { title: "Giveaway" }),
    "Campaign earnings released",
    'Your held earnings for "Giveaway" have been released to your wallet.',
  ],
];

describe("notification templates en+fa", () => {
  it.each(CASES)("%s: en unchanged, fa Persian", (_name, text, enTitle, enBody) => {
    expect(text.en.title).toBe(enTitle);
    expect(text.en.body).toBe(enBody);
    expect(text.fa.title).toMatch(FA);
    expect(text.fa.body).toMatch(FA);
    // No Latin digits leak into fa text (titles/notes here are digit-free
    // except amounts/counts, which must be Persian digits).
    expect(text.fa.body).not.toMatch(/[0-9]/);
    expect(text.fa.title).not.toBe(text.en.title);
  });

  it("fa keeps item titles and notes untranslated", () => {
    const won = notificationText("draw_won", { ticketNumber: 3, title: "iPhone 17", valueUsd: 10 });
    expect(won.fa.body).toContain("iPhone 17");
    expect(won.fa.body).toContain("شمارهٔ ۳");
    const rejected = notificationText("topup_rejected", { note: "blurry" });
    expect(rejected.fa.body).toContain("blurry");
  });

  it("refund fan-out text both reasons", () => {
    const t = refundNotificationText("iPhone");
    expect(t.en.title).toBe("Tickets refunded");
    expect(t.en.bodyPrefix).toBe('"iPhone" did not reach its required ticket count, so your ');
    expect(t.en.bodySuffix).toBe(" ticket(s) were refunded in full.");
    expect(t.fa.title).toMatch(FA);
    expect(t.fa.bodyPrefix).toContain("iPhone");
    const v = refundNotificationText("iPhone", "voided");
    expect(v.en.bodyPrefix).toBe('"iPhone" was cancelled by the platform, so your ');
    expect(v.fa.bodyPrefix).toMatch(FA);
  });
});
