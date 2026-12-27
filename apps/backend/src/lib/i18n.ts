// Per-user notification language (en/fa) + localized notification templates.
//
// Language model: users.language is 'en' | 'fa' | null (unset) and
// users.language_explicit marks a deliberate PUT /api/me/language choice.
// Telegram language_code 'fa*' seeds 'fa' at upsert/migration time only
// while language is unset; an explicit choice is never overwritten by
// later initData. Unset/no signal defaults to 'en'.
//
// Templates: every user-facing notification title/body is built here in
// both languages at creation time; enqueueNotification / the set-based
// fan-outs pick the recipient's language inside the same transaction, so
// the in-app record and the Telegram message carry identical text.
// Broadcasts are NOT localized: they stay exactly as the admin wrote them.
// English strings are byte-identical to the pre-i18n call sites. Persian
// is natural plain text (RTL-safe, no markup), Persian digits for
// amounts/counts, money values exact (same cents, only digit glyphs and
// the decimal separator change). Item titles, admin notes and reasons are
// user/admin content and pass through untranslated.

export type Language = "en" | "fa";

export function isLanguage(value: unknown): value is Language {
  return value === "en" || value === "fa";
}

/** Seed from a Telegram language_code: 'fa', 'fa-IR', ... -> 'fa', else null. */
export function seedLanguageFromCode(languageCode: string | null | undefined): Language | null {
  if (!languageCode) return null;
  return languageCode.toLowerCase().startsWith("fa") ? "fa" : null;
}

/** Effective language for a stored value: only an explicit/stored 'fa' is fa. */
export function effectiveLanguage(stored: string | null | undefined): Language {
  return stored === "fa" ? "fa" : "en";
}

const FA_DIGITS = "۰۱۲۳۴۵۶۷۸۹";

/** Latin digits -> Persian digits; every other character untouched. */
export function faDigits(text: string): string {
  return text.replace(/[0-9]/g, (d) => FA_DIGITS[Number(d)] ?? d);
}

/** USD amount, exact cents: en "$12.50", fa "$۱۲٫۵۰" (Persian decimal sep). */
export function formatUsd(language: Language, amountUsd: number): string {
  const fixed = amountUsd.toFixed(2);
  return language === "fa" ? `$${faDigits(fixed).replace(".", "٫")}` : `$${fixed}`;
}

/** Rial amount: en "1000000 rial" (as before), fa grouped "۱٬۰۰۰٬۰۰۰ ریال". */
export function formatRial(language: Language, amountRial: string | number | bigint): string {
  const raw = amountRial.toString();
  if (language !== "fa") return `${raw} rial`;
  const grouped = raw.replace(/\B(?=(\d{3})+(?!\d))/g, "٬");
  return `${faDigits(grouped)} ریال`;
}

export interface LocalizedText {
  title: string;
  body: string;
}

export interface LocalizedNotification {
  en: LocalizedText;
  fa: LocalizedText;
}

export function pickLocalized(text: LocalizedNotification, language: Language): LocalizedText {
  return language === "fa" ? text.fa : text.en;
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

type Template<K extends NotificationTemplateKey> = (
  params: NotificationTemplateParams[K],
) => LocalizedNotification;

const TEMPLATES: { [K in NotificationTemplateKey]: Template<K> } = {
  draw_won: (p) => ({
    en: {
      title: "You won!",
      body: `Your ticket #${p.ticketNumber} won "${p.title}" (${formatUsd("en", p.valueUsd)} credited to your wallet).`,
    },
    fa: {
      title: "برنده شدید!",
      body: `بلیت شمارهٔ ${faDigits(String(p.ticketNumber))} شما در قرعه‌کشی «${p.title}» برنده شد و مبلغ ${formatUsd("fa", p.valueUsd)} به کیف پول‌تان واریز شد.`,
    },
  }),
  draw_completed: (p) => ({
    en: {
      title: "Draw completed",
      body: `The draw for "${p.title}" is complete. Winning ticket: #${p.ticketNumber}.`,
    },
    fa: {
      title: "قرعه‌کشی انجام شد",
      body: `قرعه‌کشی «${p.title}» انجام شد. بلیت برنده: شمارهٔ ${faDigits(String(p.ticketNumber))}.`,
    },
  }),
  draw_rerolled: (p) => ({
    en: {
      title: "Draw completed (reroll pool)",
      body: `The draw for "${p.title}" is complete. Winning ticket: #${p.ticketNumber}.`,
    },
    fa: {
      title: "قرعه‌کشی انجام شد (استخر قرعه‌کشی مجدد)",
      body: `قرعه‌کشی «${p.title}» انجام شد. بلیت برنده: شمارهٔ ${faDigits(String(p.ticketNumber))}.`,
    },
  }),
  topup_confirmed: (p) => ({
    en: {
      title: "Top-up confirmed",
      body: `Your wallet was credited ${formatUsd("en", p.amountUsd)}.`,
    },
    fa: {
      title: "شارژ کیف پول تأیید شد",
      body: `مبلغ ${formatUsd("fa", p.amountUsd)} به کیف پول شما اضافه شد.`,
    },
  }),
  topup_confirmed_rial: (p) => ({
    en: {
      title: "Top-up confirmed",
      body: `Your ${formatRial("en", p.amountRial)} top-up was confirmed and your wallet was credited ${formatUsd("en", p.amountUsd)} at the locked rate.`,
    },
    fa: {
      title: "شارژ کیف پول تأیید شد",
      body: `شارژ ${formatRial("fa", p.amountRial)} شما تأیید شد و معادل ${formatUsd("fa", p.amountUsd)} با نرخ قفل‌شده به کیف پول‌تان اضافه شد.`,
    },
  }),
  topup_rejected: (p) => ({
    en: {
      title: "Top-up not approved",
      body: p.note
        ? `Your manual top-up was not approved: ${p.note}`
        : "Your manual top-up was not approved.",
    },
    fa: {
      title: "شارژ کیف پول تأیید نشد",
      body: p.note
        ? `شارژ دستی کیف پول شما تأیید نشد: ${p.note}`
        : "شارژ دستی کیف پول شما تأیید نشد.",
    },
  }),
  withdrawal_paid: (p) => ({
    en: {
      title: "Withdrawal paid",
      body: `Your ${formatUsd("en", p.amountUsd)} withdrawal has been paid.`,
    },
    fa: {
      title: "برداشت پرداخت شد",
      body: `برداشت ${formatUsd("fa", p.amountUsd)} شما پرداخت شد.`,
    },
  }),
  withdrawal_paid_rial: (p) => ({
    en: {
      title: "Withdrawal paid",
      body: `Your ${formatRial("en", p.amountRial)} withdrawal has been paid.`,
    },
    fa: {
      title: "برداشت پرداخت شد",
      body: `برداشت ${formatRial("fa", p.amountRial)} شما پرداخت شد.`,
    },
  }),
  withdrawal_rejected: (p) => ({
    en: {
      title: "Withdrawal rejected",
      body: `Your withdrawal was rejected and ${formatUsd("en", p.amountUsd)} was returned to your wallet.${p.note ? ` ${p.note}` : ""}`,
    },
    fa: {
      title: "برداشت رد شد",
      body: `درخواست برداشت شما رد شد و مبلغ ${formatUsd("fa", p.amountUsd)} به کیف پول‌تان برگشت.${p.note ? ` ${p.note}` : ""}`,
    },
  }),
  withdrawal_rejected_rial: (p) => ({
    en: {
      title: "Withdrawal rejected",
      body: `Your rial withdrawal was rejected and ${formatUsd("en", p.amountUsd)} was returned to your wallet.${p.note ? ` ${p.note}` : ""}`,
    },
    fa: {
      title: "برداشت رد شد",
      body: `درخواست برداشت ریالی شما رد شد و مبلغ ${formatUsd("fa", p.amountUsd)} به کیف پول‌تان برگشت.${p.note ? ` ${p.note}` : ""}`,
    },
  }),
  kyc_approved: () => ({
    en: { title: "KYC verified", body: "Your identity verification was approved." },
    fa: { title: "احراز هویت تأیید شد", body: "احراز هویت شما تأیید شد." },
  }),
  kyc_rejected: (p) => ({
    en: {
      title: "KYC not approved",
      body: `Your identity verification was not approved.${p.note ? ` ${p.note}` : ""}`,
    },
    fa: {
      title: "احراز هویت تأیید نشد",
      body: `احراز هویت شما تأیید نشد.${p.note ? ` ${p.note}` : ""}`,
    },
  }),
  referral_bonus: (p) => ({
    en: {
      title: "Referral bonus",
      body: `You earned a ${formatUsd("en", p.amountUsd)} referral bonus.`,
    },
    fa: {
      title: "پاداش دعوت",
      body: `پاداش دعوت ${formatUsd("fa", p.amountUsd)} دریافت کردید.`,
    },
  }),
  admin_adjustment_credit: (p) => ({
    en: {
      title: "Balance adjusted",
      body: `An admin credited ${formatUsd("en", p.amountUsd)} to your wallet. Reason: ${p.reason}. New balance: ${formatUsd("en", p.balanceUsd)}.`,
    },
    fa: {
      title: "موجودی کیف پول تغییر کرد",
      body: `مدیر مبلغ ${formatUsd("fa", p.amountUsd)} به کیف پول شما اضافه کرد. دلیل: ${p.reason}. موجودی جدید: ${formatUsd("fa", p.balanceUsd)}.`,
    },
  }),
  admin_adjustment_debit: (p) => ({
    en: {
      title: "Balance adjusted",
      body: `An admin debited ${formatUsd("en", p.amountUsd)} from your wallet. Reason: ${p.reason}. New balance: ${formatUsd("en", p.balanceUsd)}.`,
    },
    fa: {
      title: "موجودی کیف پول تغییر کرد",
      body: `مدیر مبلغ ${formatUsd("fa", p.amountUsd)} از کیف پول شما کسر کرد. دلیل: ${p.reason}. موجودی جدید: ${formatUsd("fa", p.balanceUsd)}.`,
    },
  }),
  account_suspended: (p) => ({
    en: {
      title: "Account suspended",
      body: `Your account has been suspended. Ticket purchases, top-ups, and withdrawals are disabled.${p.reason ? ` Reason: ${p.reason}.` : ""}`,
    },
    fa: {
      title: "حساب شما مسدود شد",
      body: `حساب شما مسدود شده است. خرید بلیت، شارژ کیف پول و برداشت غیرفعال است.${p.reason ? ` دلیل: ${p.reason}.` : ""}`,
    },
  }),
  account_restored: () => ({
    en: { title: "Account restored", body: "Your account suspension has been lifted." },
    fa: { title: "رفع مسدودی حساب", body: "مسدودی حساب شما برداشته شد." },
  }),
  watchlist_ending_soon: (p) => ({
    en: { title: "Ending soon", body: `"${p.title}" on your watchlist ends within the hour.` },
    fa: {
      title: "به‌زودی تمام می‌شود",
      body: `قرعه‌کشی «${p.title}» در فهرست پیگیری شما کمتر از یک ساعت دیگر تمام می‌شود.`,
    },
  }),
  watchlist_almost_full: (p) => ({
    en: {
      title: "Almost full",
      body: `"${p.title}" on your watchlist is almost full (${p.ticketsSold}/${p.rerollThreshold} tickets needed).`,
    },
    fa: {
      title: "ظرفیت رو به تکمیل است",
      body: `ظرفیت قرعه‌کشی «${p.title}» در فهرست پیگیری شما رو به تکمیل است (${faDigits(String(p.ticketsSold))} از ${faDigits(String(p.rerollThreshold))} بلیت لازم).`,
    },
  }),
  sponsor_approved: () => ({
    en: {
      title: "Sponsor approved",
      body: "Your channel is verified. You can now request campaigns.",
    },
    fa: {
      title: "درخواست اسپانسری تأیید شد",
      body: "کانال شما تأیید شد. حالا می‌توانید درخواست کمپین ثبت کنید.",
    },
  }),
  sponsor_rejected: (p) => ({
    en: {
      title: "Sponsor application rejected",
      body: `Your sponsor application was rejected: ${p.note}`,
    },
    fa: { title: "درخواست اسپانسری رد شد", body: `درخواست اسپانسری شما رد شد: ${p.note}` },
  }),
  sponsor_banned: (p) => ({
    en: {
      title: "Sponsor account banned",
      body: `Your sponsor account was banned: ${p.note}. Live campaigns continue and escrow stays protected.`,
    },
    fa: {
      title: "حساب اسپانسری مسدود شد",
      body: `حساب اسپانسری شما مسدود شد: ${p.note}. کمپین‌های در حال اجرا ادامه پیدا می‌کنند و مبلغ سپرده محفوظ است.`,
    },
  }),
  sponsor_unbanned: () => ({
    en: { title: "Sponsor account restored", body: "Your sponsor account has been restored." },
    fa: { title: "رفع مسدودی حساب اسپانسری", body: "مسدودی حساب اسپانسری شما برداشته شد." },
  }),
  sponsor_channel_verified: (p) => ({
    en: {
      title: "Channel verified",
      body: p.reverify
        ? "Your channel re-verification is complete."
        : "We confirmed you admin your channel. Your sponsor application is now in manual review.",
    },
    fa: {
      title: "کانال تأیید شد",
      body: p.reverify
        ? "تأیید مجدد کانال شما کامل شد."
        : "مدیریت شما بر کانال تأیید شد. درخواست اسپانسری شما حالا در حال بررسی دستی است.",
    },
  }),
  sponsor_reverify_required: () => ({
    en: {
      title: "Channel re-verification needed",
      body: "Our bot was removed from your channel. Live campaigns continue as normal; please re-verify your channel before creating a new campaign.",
    },
    fa: {
      title: "تأیید مجدد کانال لازم است",
      body: "ربات ما از کانال شما حذف شده است. کمپین‌های در حال اجرا مثل قبل ادامه دارند؛ لطفاً پیش از ساخت کمپین جدید، کانال‌تان را دوباره تأیید کنید.",
    },
  }),
  campaign_approved: (p) => ({
    en: {
      title: "Campaign approved",
      body: `"${p.title}" was approved. Please fund the ${formatUsd("en", p.escrowDueUsd)} escrow within ${p.escrowExpiryHours} hours to go live.`,
    },
    fa: {
      title: "کمپین تأیید شد",
      body: `کمپین «${p.title}» تأیید شد. برای شروع کمپین، لطفاً مبلغ سپردهٔ ${formatUsd("fa", p.escrowDueUsd)} را ظرف ${faDigits(String(p.escrowExpiryHours))} ساعت پرداخت کنید.`,
    },
  }),
  campaign_rejected: (p) => ({
    en: {
      title: "Campaign rejected",
      body: `"${p.title}" was rejected: ${p.note}. You can edit and resubmit as a new request.`,
    },
    fa: {
      title: "کمپین رد شد",
      body: `کمپین «${p.title}» رد شد: ${p.note}. می‌توانید آن را ویرایش و به‌صورت درخواست جدید دوباره ثبت کنید.`,
    },
  }),
  campaign_escrow_rejected: (p) => ({
    en: {
      title: "Escrow receipt rejected",
      body: `Your escrow receipt for "${p.title}" was rejected: ${p.note}. The campaign is still awaiting escrow.`,
    },
    fa: {
      title: "رسید سپرده رد شد",
      body: `رسید سپردهٔ کمپین «${p.title}» رد شد: ${p.note}. کمپین همچنان منتظر پرداخت سپرده است.`,
    },
  }),
  campaign_voided: (p) => ({
    en: {
      title: "Campaign voided",
      body: `"${p.title}" was voided by the platform (${p.note}). Buyers were refunded; escrow is held pending review.`,
    },
    fa: {
      title: "کمپین لغو شد",
      body: `کمپین «${p.title}» توسط پلتفرم لغو شد (${p.note}). پول خریداران برگشت داده شد و مبلغ سپرده تا پایان بررسی نگه داشته می‌شود.`,
    },
  }),
  campaign_cancelled: (p) => ({
    en: {
      title: "Campaign cancelled",
      body: `"${p.title}" was cancelled before launch and your escrow was released in full.`,
    },
    fa: {
      title: "کمپین لغو شد",
      body: `کمپین «${p.title}» پیش از شروع لغو شد و مبلغ سپردهٔ شما به‌طور کامل برگشت.`,
    },
  }),
  campaign_paused: (p) => ({
    en: {
      title: "Campaign paused",
      body: `"${p.title}" was paused by the platform. Sales are halted; the deadline is unchanged.`,
    },
    fa: {
      title: "کمپین متوقف شد",
      body: `کمپین «${p.title}» توسط پلتفرم موقتاً متوقف شد. فروش بلیت متوقف است و مهلت پایان تغییری نکرده است.`,
    },
  }),
  campaign_resumed: (p) => ({
    en: { title: "Campaign resumed", body: `"${p.title}" was resumed by the platform.` },
    fa: { title: "کمپین از سر گرفته شد", body: `کمپین «${p.title}» توسط پلتفرم دوباره فعال شد.` },
  }),
  campaign_live: (p) => ({
    en: {
      title: "Campaign live",
      body: `"${p.title}" is live. Escrow of ${formatUsd("en", p.escrowUsd)} is locked and the prize is guaranteed to the winner.`,
    },
    fa: {
      title: "کمپین شروع شد",
      body: `کمپین «${p.title}» شروع شد. مبلغ سپردهٔ ${formatUsd("fa", p.escrowUsd)} قفل شده و جایزهٔ برنده تضمین شده است.`,
    },
  }),
  campaign_refunded: (p) => ({
    en: {
      title: "Campaign refunded",
      body: `"${p.title}" did not reach its threshold. Buyers were refunded and your ${formatUsd("en", p.prizeUsd)} escrow was returned in full.`,
    },
    fa: {
      title: "مبلغ سپردهٔ کمپین برگشت",
      body: `کمپین «${p.title}» به حد نصاب نرسید. پول خریداران برگشت داده شد و مبلغ سپردهٔ ${formatUsd("fa", p.prizeUsd)} شما به‌طور کامل برگشت.`,
    },
  }),
  campaign_share_held_refund: (p) => ({
    en: {
      title: "Campaign escrow held",
      body: `"${p.title}" did not reach its threshold. Buyer refunds are done; your escrow is held pending admin review.`,
    },
    fa: {
      title: "مبلغ سپردهٔ کمپین نگه داشته شد",
      body: `کمپین «${p.title}» به حد نصاب نرسید. پول خریداران برگشت داده شد؛ مبلغ سپردهٔ شما تا بررسی مدیر نگه داشته می‌شود.`,
    },
  }),
  campaign_settled: (p) => ({
    en: {
      title: "Campaign settled",
      body: `"${p.title}" drew a winner. You were reimbursed ${formatUsd("en", p.reimbursementUsd)} plus a ${formatUsd("en", p.sponsorShareUsd)} revenue share.`,
    },
    fa: {
      title: "تسویهٔ کمپین انجام شد",
      body: `برندهٔ کمپین «${p.title}» مشخص شد. مبلغ ${formatUsd("fa", p.reimbursementUsd)} به شما برگشت و ${formatUsd("fa", p.sponsorShareUsd)} سهم درآمد دریافت کردید.`,
    },
  }),
  campaign_share_held_settled: (p) => ({
    en: {
      title: "Campaign earnings held",
      body: `"${p.title}" drew a winner (prize paid from escrow). Your reimbursement/share is held pending admin review.`,
    },
    fa: {
      title: "درآمد کمپین نگه داشته شد",
      body: `برندهٔ کمپین «${p.title}» مشخص شد و جایزه از مبلغ سپرده پرداخت شد. بازپرداخت و سهم شما تا بررسی مدیر نگه داشته می‌شود.`,
    },
  }),
  campaign_escrow_expired: (p) => ({
    en: {
      title: "Campaign expired",
      body: `"${p.title}" expired because escrow was not paid in time. No money was moved; you can submit a new campaign.`,
    },
    fa: {
      title: "مهلت کمپین تمام شد",
      body: `مهلت کمپین «${p.title}» به دلیل پرداخت نشدن سپرده در زمان مقرر تمام شد. پولی جابه‌جا نشده است؛ می‌توانید کمپین جدیدی ثبت کنید.`,
    },
  }),
  campaign_share_released: (p) => ({
    en: {
      title: "Campaign earnings released",
      body: `Your held earnings for "${p.title}" have been released to your wallet.`,
    },
    fa: {
      title: "درآمد کمپین آزاد شد",
      body: `درآمد نگه‌داشته‌شدهٔ کمپین «${p.title}» به کیف پول شما واریز شد.`,
    },
  }),
};

/** Build a notification's en+fa text from a typed template. */
export function notificationText<K extends NotificationTemplateKey>(
  key: K,
  params: NotificationTemplateParams[K],
): LocalizedNotification {
  return TEMPLATES[key](params);
}

/**
 * Refund fan-out text: the per-buyer ticket count is spliced in SQL
 * (prefix || count || suffix), with Persian digits for fa recipients.
 */
export function refundNotificationText(
  title: string,
  reason: "threshold" | "voided" = "threshold",
): {
  en: { title: string; bodyPrefix: string; bodySuffix: string };
  fa: { title: string; bodyPrefix: string; bodySuffix: string };
} {
  return {
    en: {
      title: "Tickets refunded",
      bodyPrefix:
        reason === "voided"
          ? `"${title}" was cancelled by the platform, so your `
          : `"${title}" did not reach its required ticket count, so your `,
      bodySuffix: " ticket(s) were refunded in full.",
    },
    fa: {
      title: "پول بلیت‌ها برگشت",
      bodyPrefix:
        reason === "voided"
          ? `قرعه‌کشی «${title}» توسط پلتفرم لغو شد، بنابراین پول `
          : `قرعه‌کشی «${title}» به تعداد بلیت لازم نرسید، بنابراین پول `,
      bodySuffix: " بلیت شما به‌طور کامل برگشت داده شد.",
    },
  };
}
