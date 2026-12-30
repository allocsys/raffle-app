import type { LanguagePack } from "./types";

export const FA_DIGITS = "۰۱۲۳۴۵۶۷۸۹";

/** Latin digits -> Persian digits; every other character untouched. */
export function faDigits(text: string): string {
  return text.replace(/[0-9]/g, (d) => FA_DIGITS[Number(d)] ?? d);
}

/** USD amount, exact cents: "$۱۲٫۵۰" (Persian decimal separator). */
export const formatUsd = (amountUsd: number) =>
  `$${faDigits(amountUsd.toFixed(2)).replace(".", "٫")}`;

/** Rial amount, grouped: "۱٬۰۰۰٬۰۰۰ ریال". */
export const formatRial = (amountRial: string) =>
  `${faDigits(amountRial.replace(/\B(?=(\d{3})+(?!\d))/g, "٬"))} ریال`;

export const fa: LanguagePack = {
  code: "fa",
  digits: FA_DIGITS,
  templates: {
    draw_won: (p) => ({
      title: "برنده شدید!",
      body: `بلیت شمارهٔ ${faDigits(String(p.ticketNumber))} شما در قرعه‌کشی «${p.title}» برنده شد و مبلغ ${formatUsd(p.valueUsd)} به کیف پول‌تان واریز شد.`,
    }),
    draw_completed: (p) => ({
      title: "قرعه‌کشی انجام شد",
      body: `قرعه‌کشی «${p.title}» انجام شد. بلیت برنده: شمارهٔ ${faDigits(String(p.ticketNumber))}.`,
    }),
    draw_rerolled: (p) => ({
      title: "قرعه‌کشی با بلیت کمتر انجام شد",
      body: `قرعه‌کشی «${p.title}» انجام شد. بلیت برنده: شمارهٔ ${faDigits(String(p.ticketNumber))}.`,
    }),
    draw_starting: (p) => ({
      title: "قرعه‌کشی شروع شد",
      body: `قرعه‌کشی «${p.title}» همین حالا شروع می‌شود. موفق باشید!`,
    }),
    draw_refunded_watcher: (p) => ({
      title: "قرعه‌کشی برگشت خورد",
      body: `قرعه‌کشی «${p.title}» به تعداد بلیت لازم نرسید، بنابراین پول خریداران بلیت به‌طور کامل برگشت داده شد.`,
    }),
    topup_confirmed: (p) => ({
      title: "شارژ کیف پول تأیید شد",
      body: `مبلغ ${formatUsd(p.amountUsd)} به کیف پول شما اضافه شد.`,
    }),
    topup_confirmed_rial: (p) => ({
      title: "شارژ کیف پول تأیید شد",
      body: `شارژ ${formatRial(p.amountRial)} شما تأیید شد و معادل ${formatUsd(p.amountUsd)} با نرخ قفل‌شده به کیف پول‌تان اضافه شد.`,
    }),
    topup_rejected: (p) => ({
      title: "شارژ کیف پول تأیید نشد",
      body: p.note
        ? `شارژ دستی کیف پول شما تأیید نشد: ${p.note}`
        : "شارژ دستی کیف پول شما تأیید نشد.",
    }),
    withdrawal_paid: (p) => ({
      title: "برداشت پرداخت شد",
      body: `برداشت ${formatUsd(p.amountUsd)} شما پرداخت شد.`,
    }),
    withdrawal_paid_rial: (p) => ({
      title: "برداشت پرداخت شد",
      body: `برداشت ${formatRial(p.amountRial)} شما پرداخت شد.`,
    }),
    withdrawal_rejected: (p) => ({
      title: "برداشت رد شد",
      body: `درخواست برداشت شما رد شد و مبلغ ${formatUsd(p.amountUsd)} به کیف پول‌تان برگشت.${p.note ? ` ${p.note}` : ""}`,
    }),
    withdrawal_rejected_rial: (p) => ({
      title: "برداشت رد شد",
      body: `درخواست برداشت ریالی شما رد شد و مبلغ ${formatUsd(p.amountUsd)} به کیف پول‌تان برگشت.${p.note ? ` ${p.note}` : ""}`,
    }),
    kyc_approved: () => ({ title: "احراز هویت تأیید شد", body: "احراز هویت شما تأیید شد." }),
    kyc_rejected: (p) => ({
      title: "احراز هویت تأیید نشد",
      body: `احراز هویت شما تأیید نشد.${p.note ? ` ${p.note}` : ""}`,
    }),
    referral_bonus: (p) => ({
      title: "پاداش دعوت",
      body: `پاداش دعوت ${formatUsd(p.amountUsd)} دریافت کردید.`,
    }),
    referral_free_ticket: () => ({
      title: "بلیت رایگان گرفتید",
      body: "۵ نفر از دوستانی که دعوت کردید بلیت خریدند. یک بلیت رایگان برای هر قرعه‌کشی دارید.",
    }),
    admin_adjustment_credit: (p) => ({
      title: "موجودی کیف پول تغییر کرد",
      body: `مدیر مبلغ ${formatUsd(p.amountUsd)} به کیف پول شما اضافه کرد. دلیل: ${p.reason}. موجودی جدید: ${formatUsd(p.balanceUsd)}.`,
    }),
    admin_adjustment_debit: (p) => ({
      title: "موجودی کیف پول تغییر کرد",
      body: `مدیر مبلغ ${formatUsd(p.amountUsd)} از کیف پول شما کسر کرد. دلیل: ${p.reason}. موجودی جدید: ${formatUsd(p.balanceUsd)}.`,
    }),
    account_suspended: (p) => ({
      title: "حساب شما مسدود شد",
      body: `حساب شما مسدود شده است. خرید بلیت، شارژ کیف پول و برداشت غیرفعال است.${p.reason ? ` دلیل: ${p.reason}.` : ""}`,
    }),
    account_restored: () => ({ title: "رفع مسدودی حساب", body: "مسدودی حساب شما برداشته شد." }),
    watchlist_ending_soon: (p) => ({
      title: "به‌زودی تمام می‌شود",
      body: `قرعه‌کشی «${p.title}» در فهرست پیگیری شما کمتر از یک ساعت دیگر تمام می‌شود.`,
    }),
    watchlist_almost_full: (p) => ({
      title: "ظرفیت رو به تکمیل است",
      body: `ظرفیت قرعه‌کشی «${p.title}» در فهرست پیگیری شما رو به تکمیل است (${faDigits(String(p.ticketsSold))} از ${faDigits(String(p.rerollThreshold))} بلیت لازم).`,
    }),
    sponsor_approved: () => ({
      title: "درخواست اسپانسری تأیید شد",
      body: "کانال شما تأیید شد. حالا می‌توانید درخواست کمپین ثبت کنید.",
    }),
    sponsor_rejected: (p) => ({
      title: "درخواست اسپانسری رد شد",
      body: `درخواست اسپانسری شما رد شد: ${p.note}`,
    }),
    sponsor_banned: (p) => ({
      title: "حساب اسپانسری مسدود شد",
      body: `حساب اسپانسری شما مسدود شد: ${p.note}. کمپین‌های در حال اجرا ادامه پیدا می‌کنند و مبلغ سپرده محفوظ است.`,
    }),
    sponsor_unbanned: () => ({
      title: "رفع مسدودی حساب اسپانسری",
      body: "مسدودی حساب اسپانسری شما برداشته شد.",
    }),
    sponsor_channel_verified: (p) => ({
      title: "کانال تأیید شد",
      body: p.reverify
        ? "تأیید مجدد کانال شما کامل شد."
        : "مدیریت شما بر کانال تأیید شد. درخواست اسپانسری شما حالا در حال بررسی دستی است.",
    }),
    sponsor_reverify_required: () => ({
      title: "تأیید مجدد کانال لازم است",
      body: "ربات ما از کانال شما حذف شده است. کمپین‌های در حال اجرا مثل قبل ادامه دارند؛ لطفاً پیش از ساخت کمپین جدید، کانال‌تان را دوباره تأیید کنید.",
    }),
    campaign_approved: (p) => ({
      title: "کمپین تأیید شد",
      body: `کمپین «${p.title}» تأیید شد. برای شروع کمپین، لطفاً مبلغ سپردهٔ ${formatUsd(p.escrowDueUsd)} را ظرف ${faDigits(String(p.escrowExpiryHours))} ساعت پرداخت کنید.`,
    }),
    campaign_rejected: (p) => ({
      title: "کمپین رد شد",
      body: `کمپین «${p.title}» رد شد: ${p.note}. می‌توانید آن را ویرایش و به‌صورت درخواست جدید دوباره ثبت کنید.`,
    }),
    campaign_escrow_rejected: (p) => ({
      title: "رسید سپرده رد شد",
      body: `رسید سپردهٔ کمپین «${p.title}» رد شد: ${p.note}. کمپین همچنان منتظر پرداخت سپرده است.`,
    }),
    campaign_voided: (p) => ({
      title: "کمپین لغو شد",
      body: `کمپین «${p.title}» توسط پلتفرم لغو شد (${p.note}). پول خریداران برگشت داده شد و مبلغ سپرده تا پایان بررسی نگه داشته می‌شود.`,
    }),
    sponsor_claim_request: (p) => ({
      title: "کانال شما منتقل شود؟",
      body: `${p.requester}، مالک @${p.channel}، می‌خواهد پروفایل اسپانسری آن را به حساب خود منتقل کند. با تأیید شما، این حساب دیگر اسپانسر آن نخواهد بود. کیف پول و بلیت‌های شما می‌ماند. مهلت: ۴۸ ساعت.`,
    }),
    sponsor_claim_buttons: () => ({ title: "✅ تأیید", body: "❌ رد" }),
    sponsor_claim_decided: (p) => ({
      title: p.approved ? "کانال منتقل شد" : "انتقال رد شد",
      body: p.approved
        ? `@${p.channel} اکنون متعلق به این حساب است.`
        : `حسابی که @${p.channel} را دارد، انتقال را رد کرد.`,
    }),
    sponsor_claim_result: (p) => ({
      title: "انتقال کانال",
      body: {
        approved: "تأیید شد. کانال منتقل شد.",
        declined: "رد شد. چیزی تغییر نکرد.",
        gone: "این درخواست دیگر باز نیست.",
        blocked: "فعلاً امکان انتقال نیست. چیزی تغییر نکرد؛ با پشتیبانی تماس بگیرید.",
      }[p.result],
    }),
    campaign_cancelled: (p) => ({
      title: "کمپین لغو شد",
      body: `کمپین «${p.title}» پیش از شروع لغو شد و مبلغ سپردهٔ شما به‌طور کامل برگشت.`,
    }),
    campaign_paused: (p) => ({
      title: "کمپین متوقف شد",
      body: `کمپین «${p.title}» توسط پلتفرم موقتاً متوقف شد. فروش بلیت متوقف است و مهلت پایان تغییری نکرده است.`,
    }),
    campaign_resumed: (p) => ({
      title: "کمپین از سر گرفته شد",
      body: `کمپین «${p.title}» توسط پلتفرم دوباره فعال شد.`,
    }),
    campaign_live: (p) => ({
      title: "کمپین شروع شد",
      body: `کمپین «${p.title}» شروع شد. مبلغ سپردهٔ ${formatUsd(p.escrowUsd)} قفل شده و جایزهٔ برنده تضمین شده است.`,
    }),
    campaign_refunded: (p) => ({
      title: "مبلغ سپردهٔ کمپین برگشت",
      body: `کمپین «${p.title}» به حد نصاب نرسید. پول خریداران برگشت داده شد و مبلغ سپردهٔ ${formatUsd(p.prizeUsd)} شما به‌طور کامل برگشت.`,
    }),
    campaign_share_held_refund: (p) => ({
      title: "مبلغ سپردهٔ کمپین نگه داشته شد",
      body: `کمپین «${p.title}» به حد نصاب نرسید. پول خریداران برگشت داده شد؛ مبلغ سپردهٔ شما تا بررسی مدیر نگه داشته می‌شود.`,
    }),
    campaign_settled: (p) => ({
      title: "تسویهٔ کمپین انجام شد",
      body: `برندهٔ کمپین «${p.title}» مشخص شد. مبلغ ${formatUsd(p.reimbursementUsd)} به شما برگشت و ${formatUsd(p.sponsorShareUsd)} سهم درآمد دریافت کردید.`,
    }),
    campaign_share_held_settled: (p) => ({
      title: "درآمد کمپین نگه داشته شد",
      body: `برندهٔ کمپین «${p.title}» مشخص شد و جایزه از مبلغ سپرده پرداخت شد. بازپرداخت و سهم شما تا بررسی مدیر نگه داشته می‌شود.`,
    }),
    campaign_escrow_expired: (p) => ({
      title: "مهلت کمپین تمام شد",
      body: `مهلت کمپین «${p.title}» به دلیل پرداخت نشدن سپرده در زمان مقرر تمام شد. پولی جابه‌جا نشده است؛ می‌توانید کمپین جدیدی ثبت کنید.`,
    }),
    campaign_share_released: (p) => ({
      title: "درآمد کمپین آزاد شد",
      body: `درآمد نگه‌داشته‌شدهٔ کمپین «${p.title}» به کیف پول شما واریز شد.`,
    }),
  },
  refund: (title, reason) => ({
    title: "پول بلیت‌ها برگشت",
    bodyPrefix:
      reason === "voided"
        ? `قرعه‌کشی «${title}» توسط پلتفرم لغو شد، بنابراین پول `
        : `قرعه‌کشی «${title}» به تعداد بلیت لازم نرسید، بنابراین پول `,
    bodySuffix: " بلیت شما به‌طور کامل برگشت داده شد.",
  }),
};
