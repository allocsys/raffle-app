// Batch 5 — Persian + English localization (see design.md "Batch 5"). Two-language dictionary +
// a LanguageProvider that drives `dir`/`lang` on the document root, per the CSS-logical-properties
// RTL strategy (design.md: "one codebase auto-mirrors under dir='rtl'"). Numeral formatting
// (Persian digits) is intentionally NOT implemented here — still an open question in plan.md's
// Open Questions list; numbers stay Western/Latin digits and are wrapped with the <Ltr> helper by
// callers so grouping/punctuation doesn't get bidi-reordered under RTL (design.md's "content that
// must stay LTR regardless of layout direction" caveat — USD/toman figures, ticket counts, draw
// seeds, @handles).
import { createContext, useContext, useEffect, useMemo, useState, Fragment, type ReactNode } from "react";

export type Language = "en" | "fa";

export interface Strings {
  // Cross-cutting words used to compose numeric phrases (odds ratios, countdowns) from a shared
  // shape across screens, rather than baking pre-formatted English sentences into mock data (the
  // old "1 in 850" / "2d 14h left" strings couldn't be numeral-formatted or translated at all —
  // see OddsText/Countdown below, which compose these with <Num> instead).
  common: {
    daysShort: string;
    hoursShort: string;
    minutesShort: string;
    secondsShort: string;
    left: string;
    ended: string;
  };
  tabs: { feed: string; watchlist: string; wallet: string; profile: string };
  feed: {
    brand: string;
    liveNow: string;
    winnerWall: string;
    wonBadge: string;
    heroEndingSoon: string;
    heroTicketPrice: string;
    heroDrawIn: string;
    heroTicketsWord: string;
    heroOddsWord: string;
    heroBuyButton: string;
    loading: string;
    loadError: string;
  };
  itemCard: {
    perTicket: string;
    toman: string;
    sold: string;
    addToWatchlist: string;
    removeFromWatchlist: string;
  };
  watchlist: {
    title: string;
    savedLabel: string;
    emptyHeadline: string;
    emptyBody: string;
    browseFeed: string;
    loading: string;
    loadError: string;
  };
  itemDetail: {
    itemValue: string;
    perTicket: string;
    toman: string;
    buyWord: string;
    ticketWord: string;
    ticketsWord: string;
    quantity: string;
    addToWatchlist: string;
    removeFromWatchlist: string;
    back: string;
    loading: string;
    notFound: string;
    loadError: string;
    paused: string;
    temporarilyPaused: string;
    viewResult: string;
    buying: string;
    buyErrors: {
      insufficientBalance: string;
      itemNotOpen: string;
      itemPaused: string;
      notEnoughTicketsRemaining: string;
      generic: string;
    };
  };
  draw: {
    wonSuffix: string;
    shareWin: string;
    winningTicket: string;
    totalTickets: string;
    drawSeed: string;
    verify: string;
    backToFeed: string;
    loading: string;
    notFound: string;
    loadError: string;
    pending: string;
    rerolledShort: string;
  };
  wallet: {
    balance: string;
    toman: string;
    topUp: string;
    topUpMethod: string;
    transactionHistory: string;
    depositDetails: string;
    loading: string;
    loadError: string;
    noTransactions: string;
    ticketWord: string;
    ticketsWord: string;
    starsPreparing: string;
    starsConfirming: string;
    starsFailed: string;
    starsRetry: string;
    txType: {
      topupCrypto: string;
      topupStars: string;
      topupIrr: string;
      ticketPurchase: string;
      refund: string;
      payout: string;
      referralBonus: string;
      firstChargeBonus: string;
    };
  };
  settings: {
    verification: string;
    verified: string;
    language: string;
    english: string;
    persian: string;
    referralProgram: string;
    terms: string;
    support: string;
  };
  referral: {
    title: string;
    back: string;
    linkCaption: string;
    share: string;
    copied: string;
    referredLabel: string;
    earnedLabel: string;
    activeLegend: string;
    joinedOnlyLegend: string;
    referredUsersTitle: string;
    noReferrals: string;
    joinedWord: string;
    toppedUpWord: string;
    loading: string;
    loadError: string;
  };
  topup: {
    title: string;
    back: string;
    network: string;
    address: string;
    copy: string;
    copied: string;
    waitingConfirmation: string;
    amountLabel: string;
    gateway: string;
    continueTo: string;
    creatingRequest: string;
    waitingGatewayConfirmation: string;
    failedTitle: string;
    failedBody: string;
    expiredTitle: string;
    expiredBody: string;
    tryAgain: string;
  };
  kyc: {
    title: string;
    back: string;
    intro: string;
    dobLabel: string;
    idType: string;
    passport: string;
    nationalId: string;
    uploadHint: string;
    privacyNote: string;
    submit: string;
    underReviewTitle: string;
    underReviewBody: string;
    verifiedTitle: string;
    verifiedBody: string;
    resubmitTitle: string;
    resubmitBody: string;
    resubmitCta: string;
  };
  bonus: {
    title: string;
    topUpLabel: string;
    bonusLabel: string;
    newTotalLabel: string;
    continueCta: string;
  };
  outcome: {
    refundHeadline: string;
    refundBody: string;
    refundAmountLabel: string;
    yourTicketsLabel: string;
    soldVsNeededLabel: string;
    rerollHeadline: string;
    rerollBody: string;
    originalOddsLabel: string;
    newOddsLabel: string;
    backToFeed: string;
    loading: string;
    notFound: string;
    loadError: string;
  };
  share: {
    purchaseCaption: string;
    winCaption: string;
    oddsWord: string;
    brand: string;
    shareButton: string;
    preparing: string;
    downloadedNotice: string;
    shareFailed: string;
    tryAgain: string;
  };
}

const en: Strings = {
  common: {
    daysShort: "d",
    hoursShort: "h",
    minutesShort: "m",
    secondsShort: "s",
    left: "left",
    ended: "Ended",
  },
  tabs: { feed: "Feed", watchlist: "Watchlist", wallet: "Wallet", profile: "Profile" },
  feed: {
    brand: "Raffle",
    liveNow: "Live now",
    winnerWall: "Winner wall",
    wonBadge: "won",
    heroEndingSoon: "ending soon",
    heroTicketPrice: "ticket price",
    heroDrawIn: "draw in",
    heroTicketsWord: "tickets",
    heroOddsWord: "odds",
    heroBuyButton: "Buy a ticket",
    loading: "Loading items...",
    loadError: "Couldn't load items. Try again shortly.",
  },
  itemCard: {
    perTicket: "/ticket",
    toman: "toman",
    sold: "sold",
    addToWatchlist: "Add to watchlist",
    removeFromWatchlist: "Remove from watchlist",
  },
  watchlist: {
    title: "Watchlist",
    savedLabel: "Saved raffles",
    emptyHeadline: "Nothing saved yet",
    emptyBody: "Items you save show up here.",
    browseFeed: "Browse the feed",
    loading: "Loading your watchlist...",
    loadError: "Couldn't load your watchlist. Try again shortly.",
  },
  itemDetail: {
    itemValue: "Item value",
    perTicket: "Per ticket",
    toman: "toman",
    buyWord: "Buy",
    ticketWord: "ticket",
    ticketsWord: "tickets",
    quantity: "Quantity",
    addToWatchlist: "♡ Add to watchlist",
    removeFromWatchlist: "♥ Remove from watchlist",
    back: "Back",
    loading: "Loading...",
    notFound: "Item not found",
    loadError: "Something went wrong loading this item.",
    paused: "Paused",
    temporarilyPaused: "Temporarily paused",
    viewResult: "View result",
    buying: "Buying...",
    buyErrors: {
      insufficientBalance: "Not enough balance. Top up your wallet first.",
      itemNotOpen: "This item is no longer open for purchase.",
      itemPaused: "This item is temporarily paused.",
      notEnoughTicketsRemaining: "Not enough tickets remaining -- try a smaller quantity.",
      generic: "Couldn't complete the purchase. Try again shortly.",
    },
  },
  draw: {
    wonSuffix: "won",
    shareWin: "Share",
    winningTicket: "Winning ticket",
    totalTickets: "Total tickets",
    drawSeed: "Draw seed",
    verify: "Verify this draw",
    backToFeed: "Back to feed",
    loading: "Loading draw result...",
    notFound: "This item hasn't been drawn yet.",
    loadError: "Couldn't load the draw result. Try again shortly.",
    pending: "Draw is queued and hasn't run yet. Check back soon.",
    rerolledShort: "This draw was rerolled with fewer tickets.",
  },
  wallet: {
    balance: "Balance",
    toman: "toman",
    topUp: "Top up",
    topUpMethod: "Top-up method",
    transactionHistory: "Transaction history",
    depositDetails: "Deposit details open here.",
    loading: "Loading wallet...",
    loadError: "Couldn't load your wallet. Try again shortly.",
    noTransactions: "No transactions yet",
    ticketWord: "ticket",
    ticketsWord: "tickets",
    starsPreparing: "Opening Telegram payment...",
    starsConfirming: "Waiting for payment confirmation",
    starsFailed: "Stars payment failed. Please try again.",
    starsRetry: "Try again",
    txType: {
      topupCrypto: "Crypto top-up",
      topupStars: "Telegram Stars top-up",
      topupIrr: "Rial top-up",
      ticketPurchase: "Ticket purchase",
      refund: "Refund",
      payout: "Payout",
      referralBonus: "Referral bonus",
      firstChargeBonus: "First-charge bonus",
    },
  },
  settings: {
    verification: "Verification",
    verified: "Verified",
    language: "Language",
    english: "English",
    persian: "فارسی",
    referralProgram: "Referral program",
    terms: "Terms & conditions",
    support: "Support",
  },
  referral: {
    title: "Referral program",
    back: "Back",
    linkCaption: "Your referral link",
    share: "Copy link",
    copied: "Copied",
    referredLabel: "Referred",
    earnedLabel: "Earned",
    activeLegend: "Topped up",
    joinedOnlyLegend: "Joined only",
    referredUsersTitle: "Referred users",
    noReferrals: "No referrals yet. Share your link to get started.",
    joinedWord: "joined",
    toppedUpWord: "topped up",
    loading: "Loading your referral stats...",
    loadError: "Couldn't load your referral stats. Try again shortly.",
  },
  topup: {
    title: "Top up",
    back: "Back",
    network: "Network",
    address: "Address",
    copy: "Copy",
    copied: "Copied",
    waitingConfirmation: "Waiting for on-chain confirmation",
    amountLabel: "Amount",
    gateway: "Gateway",
    continueTo: "Continue to",
    creatingRequest: "Setting up your top-up...",
    waitingGatewayConfirmation: "Waiting for payment confirmation",
    failedTitle: "Top-up failed",
    failedBody: "Something went wrong with this top-up. Please try again.",
    expiredTitle: "Request expired",
    expiredBody: "This top-up request has expired. Start a new one.",
    tryAgain: "Try again",
  },
  kyc: {
    title: "Verification",
    back: "Back",
    intro: "Required to buy tickets and receive payouts. Takes about 2 minutes.",
    dobLabel: "Date of birth",
    idType: "ID type",
    passport: "Passport",
    nationalId: "National ID",
    uploadHint: "Take a clear photo of the front of your ID",
    privacyNote: "Your ID is used for verification only and never shared.",
    submit: "Submit",
    underReviewTitle: "Under review",
    underReviewBody: "We'll notify you automatically once this is done. Usually takes under a day.",
    verifiedTitle: "Verified",
    verifiedBody: "You can now buy tickets and your referrals count toward the verified tier.",
    resubmitTitle: "Needs resubmission",
    resubmitBody: "Your photo was too blurry to read. Try again in good lighting.",
    resubmitCta: "Resubmit",
  },
  bonus: {
    title: "You got a first-charge bonus",
    topUpLabel: "Top-up",
    bonusLabel: "Bonus",
    newTotalLabel: "New balance",
    continueCta: "Continue",
  },
  outcome: {
    refundHeadline: "Not enough tickets sold",
    refundBody: "This item didn't reach its minimum, so it's been refunded to your wallet.",
    refundAmountLabel: "Refund amount",
    yourTicketsLabel: "Your tickets",
    soldVsNeededLabel: "Sold / needed",
    rerollHeadline: "Draw proceeding with fewer tickets",
    rerollBody: "Not enough tickets sold to hit the target, but everyone's odds just improved.",
    originalOddsLabel: "Original odds",
    newOddsLabel: "New odds",
    backToFeed: "Back to feed",
    loading: "Loading outcome...",
    notFound: "There's no outcome to show for this item yet.",
    loadError: "Couldn't load this outcome. Try again shortly.",
  },
  share: {
    purchaseCaption: "I just entered to win",
    winCaption: "I just won",
    oddsWord: "odds",
    brand: "Raffle",
    shareButton: "Share",
    preparing: "Preparing image...",
    downloadedNotice: "Image saved -- attach it to your message along with the caption text",
    shareFailed: "Couldn't prepare the share image. Try again.",
    tryAgain: "Try again",
  },
};

// NOTE: an AI-performed linguistic QA pass (not a substitute for native-speaker sign-off, still
// flagged in plan.md before real launch) tightened a few entries below: liveNow/heroEndingSoon/
// heroDrawIn were literal-but-awkward first-pass translations, reworded for how these phrases are
// actually used as short section/badge labels; watchlist's empty headline was missing "yet";
// referralProgram/title dropped an unidiomatic "به". Everything else reviewed and left as-is.
const fa: Strings = {
  common: {
    daysShort: " روز",
    hoursShort: " ساعت",
    minutesShort: " دقیقه",
    secondsShort: " ثانیه",
    left: "مانده",
    ended: "پایان یافت",
  },
  tabs: { feed: "فید", watchlist: "علاقه‌مندی‌ها", wallet: "کیف پول", profile: "پروفایل" },
  feed: {
    brand: "رافل",
    liveNow: "در حال برگزاری",
    winnerWall: "دیوار برندگان",
    wonBadge: "برنده",
    heroEndingSoon: "رو به پایان",
    heroTicketPrice: "قیمت بلیت",
    heroDrawIn: "تا قرعه‌کشی",
    heroTicketsWord: "بلیت",
    heroOddsWord: "شانس",
    heroBuyButton: "خرید بلیت",
    loading: "در حال بارگذاری آیتم‌ها...",
    loadError: "بارگذاری آیتم‌ها با خطا مواجه شد. کمی بعد دوباره امتحان کنید.",
  },
  itemCard: {
    perTicket: "/بلیت",
    toman: "تومان",
    sold: "فروخته شده",
    addToWatchlist: "افزودن به علاقه‌مندی‌ها",
    removeFromWatchlist: "حذف از علاقه‌مندی‌ها",
  },
  watchlist: {
    title: "علاقه‌مندی‌ها",
    savedLabel: "قرعه‌کشی‌های ذخیره‌شده",
    emptyHeadline: "هنوز چیزی ذخیره نشده",
    emptyBody: "آیتم‌هایی که ذخیره می‌کنید اینجا نمایش داده می‌شوند.",
    browseFeed: "مشاهده فید",
    loading: "در حال بارگذاری علاقه‌مندی‌ها...",
    loadError: "بارگذاری علاقه‌مندی‌ها با خطا مواجه شد. کمی بعد دوباره امتحان کنید.",
  },
  itemDetail: {
    itemValue: "ارزش آیتم",
    perTicket: "هر بلیت",
    toman: "تومان",
    buyWord: "خرید",
    ticketWord: "بلیت",
    ticketsWord: "بلیت",
    quantity: "مقدار",
    addToWatchlist: "♡ افزودن به علاقه‌مندی‌ها",
    removeFromWatchlist: "♥ حذف از علاقه‌مندی‌ها",
    back: "بازگشت",
    loading: "در حال بارگذاری...",
    notFound: "آیتم یافت نشد",
    loadError: "بارگذاری این آیتم با خطا مواجه شد.",
    paused: "متوقف شده",
    temporarilyPaused: "موقتاً متوقف شده",
    viewResult: "مشاهده نتیجه",
    buying: "در حال خرید...",
    buyErrors: {
      insufficientBalance: "موجودی کافی نیست. ابتدا کیف پول خود را شارژ کنید.",
      itemNotOpen: "این آیتم دیگر برای خرید باز نیست.",
      itemPaused: "این آیتم موقتاً متوقف شده است.",
      notEnoughTicketsRemaining: "بلیت کافی باقی نمانده -- تعداد کمتری امتحان کنید.",
      generic: "خرید انجام نشد. کمی بعد دوباره امتحان کنید.",
    },
  },
  draw: {
    wonSuffix: "برنده شد",
    shareWin: "اشتراک‌گذاری",
    winningTicket: "بلیت برنده",
    totalTickets: "مجموع بلیت‌ها",
    drawSeed: "کد قرعه‌کشی",
    verify: "بررسی این قرعه‌کشی",
    backToFeed: "بازگشت به فید",
    loading: "در حال بارگذاری نتیجه قرعه‌کشی...",
    notFound: "این آیتم هنوز قرعه‌کشی نشده است.",
    loadError: "بارگذاری نتیجه قرعه‌کشی با خطا مواجه شد. کمی بعد دوباره امتحان کنید.",
    pending: "قرعه‌کشی در صف است و هنوز انجام نشده. کمی بعد دوباره سر بزنید.",
    rerolledShort: "این قرعه‌کشی با تعداد بلیت کمتر دوباره انجام شد.",
  },
  wallet: {
    balance: "موجودی",
    toman: "تومان",
    topUp: "شارژ حساب",
    topUpMethod: "روش شارژ",
    transactionHistory: "تاریخچه تراکنش‌ها",
    depositDetails: "جزئیات واریز اینجا نمایش داده می‌شود.",
    loading: "در حال بارگذاری کیف پول...",
    loadError: "بارگذاری کیف پول با خطا مواجه شد. کمی بعد دوباره امتحان کنید.",
    noTransactions: "هنوز تراکنشی ثبت نشده",
    ticketWord: "بلیت",
    ticketsWord: "بلیت",
    starsPreparing: "در حال باز کردن پرداخت تلگرام...",
    starsConfirming: "در انتظار تأیید پرداخت",
    starsFailed: "پرداخت با استارز ناموفق بود. لطفاً دوباره امتحان کنید.",
    starsRetry: "تلاش مجدد",
    txType: {
      topupCrypto: "شارژ ارز دیجیتال",
      topupStars: "شارژ استارز تلگرام",
      topupIrr: "شارژ ریالی",
      ticketPurchase: "خرید بلیت",
      refund: "بازگشت وجه",
      payout: "پرداخت جایزه",
      referralBonus: "پاداش معرفی",
      firstChargeBonus: "پاداش اولین شارژ",
    },
  },
  settings: {
    verification: "احراز هویت",
    verified: "تأیید شده",
    language: "زبان",
    english: "English",
    persian: "فارسی",
    referralProgram: "برنامه معرفی دوستان",
    terms: "قوانین و مقررات",
    support: "پشتیبانی",
  },
  referral: {
    title: "برنامه معرفی دوستان",
    back: "بازگشت",
    linkCaption: "لینک معرفی شما",
    share: "کپی لینک",
    copied: "کپی شد",
    referredLabel: "معرفی‌شده",
    earnedLabel: "درآمد",
    activeLegend: "شارژ کرده",
    joinedOnlyLegend: "فقط عضو شده",
    referredUsersTitle: "کاربران معرفی‌شده",
    noReferrals: "هنوز کسی معرفی نکرده‌اید. لینک خود را به اشتراک بگذارید.",
    joinedWord: "عضو شد",
    toppedUpWord: "شارژ کرد",
    loading: "در حال بارگذاری آمار معرفی...",
    loadError: "بارگذاری آمار معرفی با خطا مواجه شد. کمی بعد دوباره امتحان کنید.",
  },
  topup: {
    title: "شارژ حساب",
    back: "بازگشت",
    network: "شبکه",
    address: "آدرس",
    copy: "کپی",
    copied: "کپی شد",
    waitingConfirmation: "در انتظار تأیید تراکنش زنجیره‌ای",
    amountLabel: "مبلغ",
    gateway: "درگاه",
    continueTo: "ادامه به",
    creatingRequest: "در حال آماده‌سازی شارژ...",
    waitingGatewayConfirmation: "در انتظار تأیید پرداخت",
    failedTitle: "شارژ ناموفق بود",
    failedBody: "مشکلی در این شارژ پیش آمد. لطفاً دوباره امتحان کنید.",
    expiredTitle: "درخواست منقضی شد",
    expiredBody: "این درخواست شارژ منقضی شده است. یک درخواست جدید شروع کنید.",
    tryAgain: "تلاش مجدد",
  },
  kyc: {
    title: "احراز هویت",
    back: "بازگشت",
    intro: "برای خرید بلیت و دریافت جوایز لازم است. حدود ۲ دقیقه طول می‌کشد.",
    dobLabel: "تاریخ تولد",
    idType: "نوع مدرک",
    passport: "پاسپورت",
    nationalId: "کارت ملی",
    uploadHint: "یک عکس واضح از روی مدرک خود بگیرید",
    privacyNote: "مدرک شما فقط برای احراز هویت استفاده می‌شود و هرگز به اشتراک گذاشته نمی‌شود.",
    submit: "ارسال",
    underReviewTitle: "در حال بررسی",
    underReviewBody: "به محض اتمام بررسی، به‌طور خودکار به شما اطلاع می‌دهیم. معمولاً کمتر از یک روز طول می‌کشد.",
    verifiedTitle: "تأیید شده",
    verifiedBody: "اکنون می‌توانید بلیت بخرید و معرفی‌های شما در سطح تأییدشده محاسبه می‌شوند.",
    resubmitTitle: "نیاز به ارسال مجدد",
    resubmitBody: "عکس شما برای خواندن خیلی تار بود. در نور مناسب دوباره امتحان کنید.",
    resubmitCta: "ارسال مجدد",
  },
  bonus: {
    title: "پاداش اولین شارژ را دریافت کردید",
    topUpLabel: "شارژ",
    bonusLabel: "پاداش",
    newTotalLabel: "موجودی جدید",
    continueCta: "ادامه",
  },
  outcome: {
    refundHeadline: "بلیت کافی فروخته نشد",
    refundBody: "این آیتم به حد نصاب نرسید، بنابراین مبلغ به کیف پول شما بازگردانده شد.",
    refundAmountLabel: "مبلغ بازگشتی",
    yourTicketsLabel: "بلیت‌های شما",
    soldVsNeededLabel: "فروخته‌شده / موردنیاز",
    rerollHeadline: "قرعه‌کشی با بلیت کمتر ادامه می‌یابد",
    rerollBody: "بلیت کافی برای رسیدن به هدف فروخته نشد، اما شانس همه بهتر شد.",
    originalOddsLabel: "شانس اولیه",
    newOddsLabel: "شانس جدید",
    backToFeed: "بازگشت به فید",
    loading: "در حال بارگذاری نتیجه...",
    notFound: "هنوز نتیجه‌ای برای این آیتم وجود ندارد.",
    loadError: "بارگذاری این نتیجه با خطا مواجه شد. کمی بعد دوباره امتحان کنید.",
  },
  share: {
    purchaseCaption: "من الان شرکت کردم تا برنده شوم",
    winCaption: "من الان برنده شدم",
    oddsWord: "شانس",
    brand: "رافل",
    shareButton: "اشتراک‌گذاری",
    preparing: "در حال آماده‌سازی تصویر...",
    downloadedNotice: "تصویر ذخیره شد -- آن را همراه با متن پیام به اشتراک بگذارید",
    shareFailed: "آماده‌سازی تصویر اشتراک‌گذاری با خطا مواجه شد. دوباره امتحان کنید.",
    tryAgain: "تلاش مجدد",
  },
};

const DICTS: Record<Language, Strings> = { en, fa };
const STORAGE_KEY = "raffle-language";

interface LanguageContextValue {
  language: Language;
  dir: "ltr" | "rtl";
  strings: Strings;
  setLanguage: (lang: Language) => void;
  toggleLanguage: () => void;
}

const LanguageContext = createContext<LanguageContextValue | null>(null);

function readStoredLanguage(): Language {
  if (typeof window === "undefined") return "en";
  const stored = window.localStorage.getItem(STORAGE_KEY);
  return stored === "fa" ? "fa" : "en";
}

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [language, setLanguageState] = useState<Language>(readStoredLanguage);
  const dir = language === "fa" ? "rtl" : "ltr";

  useEffect(() => {
    document.documentElement.dir = dir;
    document.documentElement.lang = language;
    window.localStorage.setItem(STORAGE_KEY, language);
  }, [language, dir]);

  const value = useMemo<LanguageContextValue>(
    () => ({
      language,
      dir,
      strings: DICTS[language],
      setLanguage: setLanguageState,
      toggleLanguage: () => setLanguageState((l) => (l === "en" ? "fa" : "en")),
    }),
    [language, dir],
  );

  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
}

export function useLanguage(): LanguageContextValue {
  const ctx = useContext(LanguageContext);
  if (!ctx) throw new Error("useLanguage must be used within a LanguageProvider");
  return ctx;
}

// Per-element dir="ltr" override helper (design.md Batch 5 caveat) — wraps content that must stay
// exactly as written, byte-for-byte, regardless of layout direction: crypto addresses, protocol/
// network names (TRC20, BEP20 — these contain digits that are part of a fixed technical name, not
// a quantity), draw seeds (verifiable hex), @handles, referral links. NEVER run digit conversion
// on this content — it needs to stay copy-pasteable and verifiable exactly as displayed.
export function Ltr({ children, mono }: { children: ReactNode; mono?: boolean }) {
  return (
    <span dir="ltr" style={{ fontFamily: mono ? "var(--font-mono)" : undefined, unicodeBidi: "isolate" }}>
      {children}
    </span>
  );
}

// Persian numeral formatting (plan.md Open Questions: "Persian numeral formatting alongside toman/
// USD figures" — now implemented). Converts Western 0-9 to Persian ۰-۹ digit glyphs; anything that
// isn't a digit (commas, currency symbols, decimal points, the ":" in a countdown clock) passes
// through untouched.
const PERSIAN_DIGITS = ["۰", "۱", "۲", "۳", "۴", "۵", "۶", "۷", "۸", "۹"];

export function toPersianDigits(value: string | number): string {
  return String(value).replace(/[0-9]/g, (d) => PERSIAN_DIGITS[Number(d)]);
}

function convertNode(node: ReactNode): ReactNode {
  if (typeof node === "string" || typeof node === "number") return toPersianDigits(node);
  if (Array.isArray(node)) {
    return node.map((child, i) => <Fragment key={i}>{convertNode(child)}</Fragment>);
  }
  return node;
}

// For genuine numeric QUANTITIES a person reads as a value — prices, ticket counts, percentages,
// countdowns, odds — as opposed to Ltr's copy-paste/verify-exact data. Renders Persian numerals
// under `fa`, Western digits under `en`, same LTR-isolation as Ltr so grouping/punctuation and
// composed number+word phrases ("۱ از ۸۵۰") don't get bidi-reordered by the surrounding RTL text.
// Any new dictionary function or literal that pre-bakes a number into an untranslated English
// sentence (the old "1 in 850" / "2d 14h left" pattern) defeats this — compose plain words with
// <Num> instead, the same anti-pattern rule that already applies to Ltr.
export function Num({ children }: { children: ReactNode }) {
  const { language } = useLanguage();
  const display = language === "fa" ? convertNode(children) : children;
  return (
    <span dir="ltr" style={{ unicodeBidi: "isolate" }}>
      {display}
    </span>
  );
}

// Renders an odds ratio (1 in N) as a percentage, from a plain denominator, so mock data and props
// can store a number instead of a pre-formatted, unlocalizable, unformattable sentence.
// IMPORTANT: this used to compose "1 ${connector} ${n}" (e.g. "1 in 850" / "۱ در ۸۵۰") inside a
// single <Num> isolate. That mixed a translated connector WORD in between two numbers inside an
// LTR-forced block — which reads fine in isolation but gets its reading order scrambled once that
// block sits inside the page's surrounding RTL flow (confirmed on-device). A percentage sidesteps
// this: the isolate now contains only digits + the neutral "%" punctuation, the same safe pattern
// already used for progressPct/ticketsSold elsewhere in the app — no translated word ever goes
// inside a Num/Ltr isolate together with numbers.
export function OddsText({ n }: { n: number }) {
  return <Num>{formatOddsPercent(n)}</Num>;
}

function formatOddsPercent(n: number): string {
  if (!n || n <= 0) return "—";
  const percent = 100 / n;
  if (percent < 0.01) return "<0.01%";
  if (percent < 1) return `${percent.toFixed(2)}%`;
  if (percent < 10) return `${percent.toFixed(1)}%`;
  return `${Math.round(percent)}%`;
}

// Locale-aware countdown, shared by Feed's hero clock and ItemDetail's granular countdown.
// `style: "clock"` -> "2d 14:23:05" (HeroCard). `style: "words"` -> "2d 14h left" (ItemDetail).
//
// IMPORTANT: this used to be `formatCountdown`, a function returning a single string like
// `${days}${daysShort} ${pad(hours)}:${pad(minutes)}:${pad(seconds)}` — daysShort/hoursShort/
// minutesShort/secondsShort/left are full translated words under fa (" روز", " ساعت", "مانده",
// etc, not neutral abbreviations), so that string mixed translated WORDS with numbers, and every
// call site wrapped the whole thing in a single <Num> isolate. That's the exact anti-pattern that
// broke OddsText's reading order under RTL (see OddsText above) — only digits + neutral
// punctuation (%, /, :, .) are safe inside one Num isolate together. Fixed the same way: each
// number gets its own <Num>, and translated words render outside any isolate, as plain RTL-flowed
// text. `days > 0 && style === "clock"` further needs the digit run split in two (the day count,
// then the HH:MM:SS clock) since a translated word sits between them.
export function Countdown({
  msRemaining,
  common,
  style,
}: {
  msRemaining: number;
  common: Strings["common"];
  style: "clock" | "words";
}): ReactNode {
  if (msRemaining <= 0) {
    return style === "clock" ? <Num>00:00:00</Num> : <>{common.ended}</>;
  }
  const totalSeconds = Math.floor(msRemaining / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (n: number) => String(n).padStart(2, "0");

  if (style === "clock") {
    const clock = `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
    if (days <= 0) return <Num>{clock}</Num>;
    return (
      <>
        <Num>{days}</Num>
        {common.daysShort} <Num>{clock}</Num>
      </>
    );
  }

  if (days > 0) {
    return (
      <>
        <Num>{days}</Num>
        {common.daysShort} <Num>{hours}</Num>
        {common.hoursShort} {common.left}
      </>
    );
  }
  if (hours > 0) {
    return (
      <>
        <Num>{hours}</Num>
        {common.hoursShort} <Num>{minutes}</Num>
        {common.minutesShort} {common.left}
      </>
    );
  }
  return (
    <>
      <Num>{minutes}</Num>
      {common.minutesShort} <Num>{seconds}</Num>
      {common.secondsShort} {common.left}
    </>
  );
}
