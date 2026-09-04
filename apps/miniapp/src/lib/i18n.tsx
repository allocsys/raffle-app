// Batch 5 — Persian + English localization (see design.md "Batch 5"). Two-language dictionary +
// a LanguageProvider that drives `dir`/`lang` on the document root, per the CSS-logical-properties
// RTL strategy (design.md: "one codebase auto-mirrors under dir='rtl'"). Numeral formatting
// (Persian digits) is intentionally NOT implemented here — still an open question in plan.md's
// Open Questions list; numbers stay Western/Latin digits and are wrapped with the <Ltr> helper by
// callers so grouping/punctuation doesn't get bidi-reordered under RTL (design.md's "content that
// must stay LTR regardless of layout direction" caveat — USD/toman figures, ticket counts, draw
// seeds, @handles).
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

export type Language = "en" | "fa";

interface Strings {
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
  };
  draw: {
    wonSuffix: string;
    winningTicket: string;
    totalTickets: string;
    drawSeed: string;
    verify: string;
    backToFeed: string;
  };
  wallet: {
    balance: string;
    toman: string;
    topUp: string;
    topUpMethod: string;
    transactionHistory: string;
    depositDetails: string;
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
    tierHelperPrefix: string;
    tierHelperSuffix: string;
    verifiedLegend: string;
    pendingLegend: string;
    referredUsersTitle: string;
    joinedWord: string;
    toppedUpWord: string;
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
  };
  share: {
    purchaseCaption: string;
    winCaption: string;
    oddsWord: string;
    brand: string;
  };
}

const en: Strings = {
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
  },
  draw: {
    wonSuffix: "won",
    winningTicket: "Winning ticket",
    totalTickets: "Total tickets",
    drawSeed: "Draw seed",
    verify: "Verify this draw",
    backToFeed: "Back to feed",
  },
  wallet: {
    balance: "Balance",
    toman: "toman",
    topUp: "Top up",
    topUpMethod: "Top-up method",
    transactionHistory: "Transaction history",
    depositDetails: "Deposit details open here.",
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
    share: "Share link",
    copied: "Copied",
    referredLabel: "Referred",
    earnedLabel: "Earned",
    tierHelperPrefix: "Invite",
    tierHelperSuffix: "more verified friends for the next tier",
    verifiedLegend: "Verified",
    pendingLegend: "Pending",
    referredUsersTitle: "Referred users",
    joinedWord: "joined",
    toppedUpWord: "topped up",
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
  },
  share: {
    purchaseCaption: "I just entered to win",
    winCaption: "I just won",
    oddsWord: "odds",
    brand: "Raffle",
  },
};

// NOTE: translations below are a reasonable first pass for the scaffold, not a final native-speaker
// review — flag for a linguistic QA pass before this ships to real Persian-speaking users.
const fa: Strings = {
  tabs: { feed: "فید", watchlist: "علاقه‌مندی‌ها", wallet: "کیف پول", profile: "پروفایل" },
  feed: {
    brand: "رافل",
    liveNow: "در حال حاضر",
    winnerWall: "دیوار برندگان",
    wonBadge: "برنده",
    heroEndingSoon: "در حال پایان",
    heroTicketPrice: "قیمت بلیت",
    heroDrawIn: "زمان قرعه‌کشی",
    heroTicketsWord: "بلیت",
    heroOddsWord: "شانس",
    heroBuyButton: "خرید بلیت",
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
    emptyHeadline: "چیزی ذخیره نشده",
    emptyBody: "آیتم‌هایی که ذخیره می‌کنید اینجا نمایش داده می‌شوند.",
    browseFeed: "مشاهده فید",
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
  },
  draw: {
    wonSuffix: "برنده شد",
    winningTicket: "بلیت برنده",
    totalTickets: "مجموع بلیت‌ها",
    drawSeed: "کد قرعه‌کشی",
    verify: "بررسی این قرعه‌کشی",
    backToFeed: "بازگشت به فید",
  },
  wallet: {
    balance: "موجودی",
    toman: "تومان",
    topUp: "شارژ حساب",
    topUpMethod: "روش شارژ",
    transactionHistory: "تاریخچه تراکنش‌ها",
    depositDetails: "جزئیات واریز اینجا نمایش داده می‌شود.",
  },
  settings: {
    verification: "احراز هویت",
    verified: "تأیید شده",
    language: "زبان",
    english: "English",
    persian: "فارسی",
    referralProgram: "برنامه معرفی به دوستان",
    terms: "قوانین و مقررات",
    support: "پشتیبانی",
  },
  referral: {
    title: "برنامه معرفی به دوستان",
    back: "بازگشت",
    linkCaption: "لینک معرفی شما",
    share: "اشتراک‌گذاری لینک",
    copied: "کپی شد",
    referredLabel: "معرفی‌شده",
    earnedLabel: "درآمد",
    tierHelperPrefix: "دعوت از",
    tierHelperSuffix: "دوست تأییدشده دیگر برای رسیدن به سطح بعدی",
    verifiedLegend: "تأییدشده",
    pendingLegend: "در انتظار",
    referredUsersTitle: "کاربران معرفی‌شده",
    joinedWord: "عضو شد",
    toppedUpWord: "شارژ کرد",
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
  },
  share: {
    purchaseCaption: "من الان شرکت کردم تا برنده شوم",
    winCaption: "من الان برنده شدم",
    oddsWord: "شانس",
    brand: "رافل",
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

// Per-element dir="ltr" override helper (design.md Batch 5 caveat) — wraps numeric/monospace
// content (USD/toman figures, ticket counts, draw seeds, @handles) so it renders left-to-right
// and isn't bidi-reordered by the surrounding RTL paragraph, regardless of active language.
export function Ltr({ children, mono }: { children: ReactNode; mono?: boolean }) {
  return (
    <span dir="ltr" style={{ fontFamily: mono ? "var(--font-mono)" : undefined, unicodeBidi: "isolate" }}>
      {children}
    </span>
  );
}
