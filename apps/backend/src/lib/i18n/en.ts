import type { LanguagePack } from "./types";

const formatUsd = (amountUsd: number) => `$${amountUsd.toFixed(2)}`;
const formatRial = (amountRial: string) => `${amountRial} rial`;

export const en: LanguagePack = {
  code: "en",
  digits: "0123456789",
  templates: {
    draw_won: (p) => ({
      title: "You won!",
      body: `Your ticket #${p.ticketNumber} won "${p.title}" (${formatUsd(p.valueUsd)} credited to your wallet).`,
    }),
    draw_completed: (p) => ({
      title: "Draw completed",
      body: `The draw for "${p.title}" is complete. Winning ticket: #${p.ticketNumber}.`,
    }),
    draw_rerolled: (p) => ({
      title: "Draw completed (reroll pool)",
      body: `The draw for "${p.title}" is complete. Winning ticket: #${p.ticketNumber}.`,
    }),
    draw_starting: (p) => ({
      title: "Draw starting",
      body: `The draw for "${p.title}" is starting now. Good luck!`,
    }),
    draw_refunded_watcher: (p) => ({
      title: "Draw refunded",
      body: `"${p.title}" did not reach its required ticket count, so ticket buyers were refunded in full.`,
    }),
    topup_confirmed: (p) => ({
      title: "Top-up confirmed",
      body: `Your wallet was credited ${formatUsd(p.amountUsd)}.`,
    }),
    topup_confirmed_rial: (p) => ({
      title: "Top-up confirmed",
      body: `Your ${formatRial(p.amountRial)} top-up was confirmed and your wallet was credited ${formatUsd(p.amountUsd)} at the locked rate.`,
    }),
    topup_rejected: (p) => ({
      title: "Top-up not approved",
      body: p.note
        ? `Your manual top-up was not approved: ${p.note}`
        : "Your manual top-up was not approved.",
    }),
    withdrawal_paid: (p) => ({
      title: "Withdrawal paid",
      body: `Your ${formatUsd(p.amountUsd)} withdrawal has been paid.`,
    }),
    withdrawal_paid_rial: (p) => ({
      title: "Withdrawal paid",
      body: `Your ${formatRial(p.amountRial)} withdrawal has been paid.`,
    }),
    withdrawal_rejected: (p) => ({
      title: "Withdrawal rejected",
      body: `Your withdrawal was rejected and ${formatUsd(p.amountUsd)} was returned to your wallet.${p.note ? ` ${p.note}` : ""}`,
    }),
    withdrawal_rejected_rial: (p) => ({
      title: "Withdrawal rejected",
      body: `Your rial withdrawal was rejected and ${formatUsd(p.amountUsd)} was returned to your wallet.${p.note ? ` ${p.note}` : ""}`,
    }),
    kyc_approved: () => ({
      title: "KYC verified",
      body: "Your identity verification was approved.",
    }),
    kyc_rejected: (p) => ({
      title: "KYC not approved",
      body: `Your identity verification was not approved.${p.note ? ` ${p.note}` : ""}`,
    }),
    referral_bonus: (p) => ({
      title: "Referral bonus",
      body: `You earned a ${formatUsd(p.amountUsd)} referral bonus.`,
    }),
    referral_free_ticket: () => ({
      title: "Free ticket earned",
      body: "5 friends you invited bought tickets. You have a free ticket to use on any raffle.",
    }),
    admin_adjustment_credit: (p) => ({
      title: "Balance adjusted",
      body: `An admin credited ${formatUsd(p.amountUsd)} to your wallet. Reason: ${p.reason}. New balance: ${formatUsd(p.balanceUsd)}.`,
    }),
    admin_adjustment_debit: (p) => ({
      title: "Balance adjusted",
      body: `An admin debited ${formatUsd(p.amountUsd)} from your wallet. Reason: ${p.reason}. New balance: ${formatUsd(p.balanceUsd)}.`,
    }),
    account_suspended: (p) => ({
      title: "Account suspended",
      body: `Your account has been suspended. Ticket purchases, top-ups, and withdrawals are disabled.${p.reason ? ` Reason: ${p.reason}.` : ""}`,
    }),
    account_restored: () => ({
      title: "Account restored",
      body: "Your account suspension has been lifted.",
    }),
    watchlist_ending_soon: (p) => ({
      title: "Ending soon",
      body: `"${p.title}" on your watchlist ends within the hour.`,
    }),
    watchlist_almost_full: (p) => ({
      title: "Almost full",
      body: `"${p.title}" on your watchlist is almost full (${p.ticketsSold}/${p.rerollThreshold} tickets needed).`,
    }),
    sponsor_approved: () => ({
      title: "Sponsor approved",
      body: "Your channel is verified. You can now request campaigns.",
    }),
    sponsor_rejected: (p) => ({
      title: "Sponsor application rejected",
      body: `Your sponsor application was rejected: ${p.note}`,
    }),
    sponsor_banned: (p) => ({
      title: "Sponsor account banned",
      body: `Your sponsor account was banned: ${p.note}. Live campaigns continue and escrow stays protected.`,
    }),
    sponsor_unbanned: () => ({
      title: "Sponsor account restored",
      body: "Your sponsor account has been restored.",
    }),
    sponsor_channel_verified: (p) => ({
      title: "Channel verified",
      body: p.reverify
        ? "Your channel re-verification is complete."
        : "We confirmed you admin your channel. Your sponsor application is now in manual review.",
    }),
    sponsor_reverify_required: () => ({
      title: "Channel re-verification needed",
      body: "Our bot was removed from your channel. Live campaigns continue as normal; please re-verify your channel before creating a new campaign.",
    }),
    campaign_approved: (p) => ({
      title: "Campaign approved",
      body: `"${p.title}" was approved. Please fund the ${formatUsd(p.escrowDueUsd)} escrow within ${p.escrowExpiryHours} hours to go live.`,
    }),
    campaign_rejected: (p) => ({
      title: "Campaign rejected",
      body: `"${p.title}" was rejected: ${p.note}. You can edit and resubmit as a new request.`,
    }),
    campaign_escrow_rejected: (p) => ({
      title: "Escrow receipt rejected",
      body: `Your escrow receipt for "${p.title}" was rejected: ${p.note}. The campaign is still awaiting escrow.`,
    }),
    campaign_voided: (p) => ({
      title: "Campaign voided",
      body: `"${p.title}" was voided by the platform (${p.note}). Buyers were refunded; escrow is held pending review.`,
    }),
    sponsor_claim_request: (p) => ({
      title: "Move your channel?",
      body: `${p.requester}, the owner of @${p.channel}, wants to move its sponsor profile to their account. If you approve, this account stops sponsoring it. Your wallet and tickets stay. Expires in 48 hours.`,
    }),
    sponsor_claim_buttons: () => ({ title: "✅ Approve", body: "❌ Decline" }),
    sponsor_claim_decided: (p) => ({
      title: p.approved ? "Channel moved" : "Move declined",
      body: p.approved
        ? `@${p.channel} now belongs to this account.`
        : `The account holding @${p.channel} declined the move.`,
    }),
    sponsor_claim_result: (p) => ({
      title: "Channel move",
      body: {
        approved: "Approved. The channel has moved.",
        declined: "Declined. Nothing changed.",
        gone: "This request is no longer open.",
        blocked: "It can't be moved right now. Nothing changed; contact support.",
      }[p.result],
    }),
    campaign_cancelled: (p) => ({
      title: "Campaign cancelled",
      body: `"${p.title}" was cancelled before launch and your escrow was released in full.`,
    }),
    campaign_paused: (p) => ({
      title: "Campaign paused",
      body: `"${p.title}" was paused by the platform. Sales are halted; the deadline is unchanged.`,
    }),
    campaign_resumed: (p) => ({
      title: "Campaign resumed",
      body: `"${p.title}" was resumed by the platform.`,
    }),
    campaign_live: (p) => ({
      title: "Campaign live",
      body: `"${p.title}" is live. Escrow of ${formatUsd(p.escrowUsd)} is locked and the prize is guaranteed to the winner.`,
    }),
    campaign_refunded: (p) => ({
      title: "Campaign refunded",
      body: `"${p.title}" did not reach its threshold. Buyers were refunded and your ${formatUsd(p.prizeUsd)} escrow was returned in full.`,
    }),
    campaign_share_held_refund: (p) => ({
      title: "Campaign escrow held",
      body: `"${p.title}" did not reach its threshold. Buyer refunds are done; your escrow is held pending admin review.`,
    }),
    campaign_settled: (p) => ({
      title: "Campaign settled",
      body: `"${p.title}" drew a winner. You were reimbursed ${formatUsd(p.reimbursementUsd)} plus a ${formatUsd(p.sponsorShareUsd)} revenue share.`,
    }),
    campaign_share_held_settled: (p) => ({
      title: "Campaign earnings held",
      body: `"${p.title}" drew a winner (prize paid from escrow). Your reimbursement/share is held pending admin review.`,
    }),
    campaign_escrow_expired: (p) => ({
      title: "Campaign expired",
      body: `"${p.title}" expired because escrow was not paid in time. No money was moved; you can submit a new campaign.`,
    }),
    campaign_share_released: (p) => ({
      title: "Campaign earnings released",
      body: `Your held earnings for "${p.title}" have been released to your wallet.`,
    }),
  },
  refund: (title, reason) => ({
    title: "Tickets refunded",
    bodyPrefix:
      reason === "voided"
        ? `"${title}" was cancelled by the platform, so your `
        : `"${title}" did not reach its required ticket count, so your `,
    bodySuffix: " ticket(s) were refunded in full.",
  }),
};
