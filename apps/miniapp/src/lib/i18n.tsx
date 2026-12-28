// Batch 5 — Persian + English localization (see design.md "Batch 5"). Two-language dictionary +
// a LanguageProvider that drives `dir`/`lang` on the document root, per the CSS-logical-properties
// RTL strategy (design.md: "one codebase auto-mirrors under dir='rtl'"). Numeral formatting
// (Persian digits) is intentionally NOT implemented here — still an open question in plan.md's
// Open Questions list; numbers stay Western/Latin digits and are wrapped with the <Ltr> helper by
// callers so grouping/punctuation doesn't get bidi-reordered under RTL (design.md's "content that
// must stay LTR regardless of layout direction" caveat — USD/toman figures, ticket counts, draw
// seeds, @handles).
import { createContext, useContext, useEffect, useMemo, useRef, useState, Fragment, type ReactNode } from "react";
import { apiFetch } from "./api";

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
    retry: string;
    loading: string;
    primaryNav: string;
  };
  tabs: { feed: string; watchlist: string; tickets: string; wallet: string; profile: string };
  feed: {
    brand: string;
      tagline: string;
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
    empty: string;
    searchPlaceholder: string;
    sortEnding: string;
    sortPriceAsc: string;
    sortPriceDesc: string;
    sortPopular: string;
    sortOdds: string;
    allCategories: string;
    noResults: string;
    clearFilters: string;
    refresh: string;
    resultsWord: string;
    sortGroup: string;
    categoryGroup: string;
    sourceGroup: string;
    sponsoredOnly: string;
    noSponsored: string;
    noSponsoredBody: string;
    salesProgress: string;
  };
  itemCard: {
    perTicket: string;
    toman: string;
    sold: string;
    addToWatchlist: string;
    removeFromWatchlist: string;
    ticketsLeftWord: string;
    almostFull: string;
    sponsored: string;
    escrowed: string;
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
    closed: string;
    soldOut: string;
    remaining: string;
    rerollThreshold: string;
    viewResult: string;
    buying: string;
    yourChance: string;
    chanceNote: string;
    balanceWord: string;
    maxWord: string;
    buyErrors: {
      insufficientBalance: string;
      itemNotOpen: string;
      itemPaused: string;
      notEnoughTicketsRemaining: string;
      dailyLimitExceeded: string;
      limitRemainingWord: string;
      limitResetsWord: string;
      generic: string;
    };
  };
  draw: {
    wonSuffix: string;
    shareWin: string;
    winningTicket: string;
    totalTickets: string;
    drawSeed: string;
    seedHash: string;
    transcript: string;
    verify: string;
    backToFeed: string;
    loading: string;
    notFound: string;
    loadError: string;
    pending: string;
    rerolledShort: string;
    verifyBody: string;
    anonymousWinner: string;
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
      withdrawal: string;
      topupManual: string;
    };
    manualTopUp: string;
    manualTopUpDesc: string;
    starsDesc: string;
    starsAmountLabel: string;
    withdrawTitle: string;
    withdrawalAmount: string;
    payoutMethod: string;
    destination: string;
    destinationHint: string;
    requestWithdrawal: string;
    withdrawalSubmitted: string;
    withdrawalFailed: string;
    withdrawalsTitle: string;
    noWithdrawals: string;
    invalidWithdrawal: string;
    methodBank: string;
    methodCrypto: string;
    methodOther: string;
    methodStars: string;
    methodTon: string;
    tonDesc: string;
    tonAmountToSend: string;
    tonAddress: string;
    tonComment: string;
    tonCommentWarning: string;
    tonOpenWallet: string;
    tonAutoCredit: string;
    tonCopy: string;
    tonUnavailable: string;
    notificationFallback: string;
    statusPending: string;
    statusApproved: string;
    statusRejected: string;
    statusPaid: string;
    statusCancelled: string;
    topUpsTitle: string;
    notificationsTitle: string;
    starsQuote: string;
    activityTitle: string;
    unreadWord: string;
    markRead: string;
    pendingTitle: string;
    requestsTitle: string;
    chooseTopUpMethod: string;
    continueWord: string;
    backWord: string;
    doneWord: string;
    closeWord: string;
    confirmWord: string;
    editWord: string;
    maxWord: string;
    availableWord: string;
    refreshWord: string;
    withdrawZeroReason: string;
    starsPay: string;
    starsAmountHint: string;
    invalidStars: string;
    withdrawConfirmTitle: string;
    withdrawReviewNote: string;
    amountExceedsBalance: string;
    bonusLocked: string;
    destinationRequired: string;
    amountRequired: string;
    activityEmptyBody: string;
    topUpRequestLabel: string;
    rialTopUp: string;
    rialTopUpDesc: string;
    usdManualTopUp: string;
    rialAmountTomanLabel: string;
    rialWord: string;
    rateLockedNote: string;
    currentRateWord: string;
    usdQuoteWord: string;
    creditedUsdWord: string;
    lockedRateWord: string;
    quoteEstimateNote: string;
    rialDestinationHint: string;
    usdHeldWord: string;
    rialPayoutWord: string;
    withdrawCurrencyLabel: string;
    invalidRialAmount: string;
    markAllRead: string;
    loadMore: string;
    starsIndicative: string;
    starsQuoteExpired: string;
    starsRequote: string;
    depositLimitExceeded: string;
    limitRemainingWord: string;
    limitResetsWord: string;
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
    kycOptional: string;
    kycNotSubmitted: string;
    kycPending: string;
    kycRejected: string;
    kycUnknown: string;
    termsUnavailable: string;
    supportUnavailable: string;
    limitsTitle: string;
    limitsBody: string;
    dailyDepositLimit: string;
    dailyTicketSpendLimit: string;
    noLimitWord: string;
    usedTodayWord: string;
    remainingTodayWord: string;
    resetsWord: string;
    saveLimits: string;
    clearLimits: string;
    limitsSaved: string;
    limitsLoadError: string;
    limitInvalid: string;
    limitPlaceholder: string;
    replayTutorial: string;
    guest: string;
    memberSince: string;
    viewWallet: string;
    pendingWord: string;
    groupAccount: string;
    groupPreferences: string;
    groupHelp: string;
    forChannelsSub: string;
    sponsorNone: string;
    referralSub: string;
    invitedWord: string;
    kycSub: string;
    notifications: string;
    notificationsSub: string;
    notifDrawResults: string;
    notifWalletActivity: string;
    notifMarketing: string;
    replaySub: string;
    termsSub: string;
    supportSub: string;
    versionWord: string;
  };
  onboarding: {
    title: string;
    skip: string;
    next: string;
    getStarted: string;
    stepLabel: string;
    goToCard: string;
    card1Title: string;
    card1Body: string;
    card2Title: string;
    card2Body: string;
    card3Title: string;
    card3Body: string;
    card4Title: string;
    card4Body: string;
    langTitle: string;
    langBody: string;
    card5Title: string;
    card5Body: string;
    haveChannel: string;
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
    anonymous: string;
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
    manualIntro: string;
    amountUsdLabel: string;
    methodLabel: string;
    bankTransfer: string;
    cryptoTransfer: string;
    otherMethod: string;
    receiptReference: string;
    receiptHint: string;
    noteLabel: string;
    submitManual: string;
    submitting: string;
    submittedTitle: string;
    submittedBody: string;
    invalidAmount: string;
    receiptRequired: string;
    submitFailed: string;
    paymentInstructionsTitle: string;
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
    documentReference: string;
    documentHint: string;
    documentTooLarge: string;
    invalidDob: string;
    under18: string;
    submitFailed: string;
    submitting: string;
    loading: string;
    reasonLabel: string;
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
    sharePng: string;
    downloadPng: string;
    styleWord: string;
  };
  myTickets: {
    title: string;
    subtitle: string;
    emptyHeadline: string;
    emptyBody: string;
    browseFeed: string;
    loading: string;
    loadError: string;
    unavailable: string;
    ticketNumbers: string;
    drawIn: string;
    statusOpen: string;
    statusWon: string;
    statusLost: string;
    statusRefunded: string;
    statusPending: string;
  };
  sponsor: {
    forChannels: string;
    title: string;
    back: string;
    loading: string;
    loadError: string;
    unavailable: string;
    refresh: string;
    introTitle: string;
    introBody: string;
    introEscrow: string;
    introShare: string;
    introRefund: string;
    channelLabel: string;
    channelPlaceholder: string;
    channelInvalid: string;
    applyCta: string;
    applying: string;
    applyFailed: string;
    channelProofRequired: string;
    applySubmitted: string;
    verifyTitle: string;
    verifyAdmin: string;
    verifyCode: string;
    verifyCodeLabel: string;
    copyCode: string;
    copied: string;
    statusPending: string;
    statusApproved: string;
    statusRejected: string;
    statusBanned: string;
    statusUnknown: string;
    pendingBody: string;
    rejectedBody: string;
    bannedBody: string;
    noteLabel: string;
    reapplyCta: string;
    subscribersWord: string;
    campaignsRunWord: string;
    prizesPaidWord: string;
    viewChannel: string;
    newCampaign: string;
    myCampaigns: string;
    noCampaigns: string;
    noCampaignsBody: string;
    formTitle: string;
    formDescription: string;
    formPrize: string;
    formDuration: string;
    daysWord: string;
    formCategory: string;
    formCategoryPlaceholder: string;
    formTags: string;
    formTagsPlaceholder: string;
    optionalWord: string;
    capNote: string;
    quoteTitle: string;
    quoteTickets: string;
    quoteThreshold: string;
    quoteEscrowDue: string;
    quoteTicketPrice: string;
    outcomeSellout: string;
    outcomeThreshold: string;
    outcomeRefund: string;
    outcomeSelloutBody: string;
    outcomeThresholdBody: string;
    outcomeRefundBody: string;
    youReceiveWord: string;
    platformWord: string;
    netWord: string;
    buyersRefundedWord: string;
    submitCampaign: string;
    submittingCampaign: string;
    campaignSubmitted: string;
    campaignFailed: string;
    errTitle: string;
    errDescription: string;
    errPrizeRange: string;
    errPrizeCap: string;
    errDuration: string;
    errCategory: string;
    errTags: string;
    campaignStatusPendingReview: string;
    campaignStatusAwaitingEscrow: string;
    campaignStatusLive: string;
    campaignStatusPaused: string;
    campaignStatusCancelled: string;
    campaignStatusCompleted: string;
    campaignStatusRefunded: string;
    campaignStatusRejected: string;
    campaignStatusExpired: string;
    campaignStatusUnknown: string;
    prizeWord: string;
    soldWord: string;
    entriesWord: string;
    revenueWord: string;
    earningsWord: string;
    timeLeftWord: string;
    escrowDueWord: string;
    escrowExpiresIn: string;
    escrowWindowNote: string;
    heldShareNote: string;
    heldShareAmount: string;
    escrowTitle: string;
    escrowWallet: string;
    escrowManual: string;
    escrowBalance: string;
    escrowInsufficient: string;
    escrowReceipt: string;
    escrowReceiptHint: string;
    escrowNote: string;
    escrowPayWallet: string;
    escrowSubmitManual: string;
    escrowSubmitting: string;
    escrowSuccessWallet: string;
    escrowSuccessManual: string;
    escrowFailed: string;
    errReceipt: string;
    errNote: string;
    shareTitle: string;
    shareLinkLabel: string;
    copyLink: string;
    copyPostEn: string;
    copyPostFa: string;
    shareCta: string;
    detailSponsorTitle: string;
    detailSubscribers: string;
    detailCampaignsRun: string;
    detailPrizesPaid: string;
    viewSponsorProfile: string;
    earningsTitle: string;
    totalEarned: string;
    escrowLocked: string;
    pendingShare: string;
    salesProgressLabel: string;
    ticketsToThreshold: string;
    thresholdMet: string;
    salesUnavailable: string;
    campaignsLoadError: string;
    profileLoading: string;
    profileUnavailable: string;
    profileLoadError: string;
    profileCampaigns: string;
    profileNoCampaigns: string;
    profileNoCampaignsBody: string;
    shareVariantsLabel: string;
    shareVariantShort: string;
    shareVariantPrize: string;
    shareVariantDeadline: string;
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
    retry: "Retry",
    loading: "Loading",
    primaryNav: "Primary",
  },
  tabs: { feed: "Feed", watchlist: "Watchlist", tickets: "My tickets", wallet: "Wallet", profile: "Profile" },
  feed: {
    brand: "Spinlet",
      tagline: "Win prizes from channels you love",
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
    empty: "No live raffles right now. Check back soon.",
    searchPlaceholder: "Search raffles…",
    sortEnding: "Ending soon",
    sortPriceAsc: "Price ↑",
    sortPriceDesc: "Price ↓",
    sortPopular: "Almost full",
    sortOdds: "Best odds",
    allCategories: "All",
    noResults: "No raffles match your search.",
    clearFilters: "Clear filters",
    refresh: "Refresh",
    resultsWord: "raffles",
    sortGroup: "Sort raffles",
    categoryGroup: "Filter by category",
    sourceGroup: "Filter by sponsor",
    sponsoredOnly: "Sponsored",
    noSponsored: "No sponsored raffles right now",
    noSponsoredBody: "Channel raffles will show up here when a sponsor goes live.",
    salesProgress: "Tickets sold",
  },
  itemCard: {
    perTicket: "/ticket",
    toman: "toman",
    sold: "sold",
    addToWatchlist: "Add to watchlist",
    removeFromWatchlist: "Remove from watchlist",
    ticketsLeftWord: "left",
    almostFull: "Almost full",
    sponsored: "Sponsored",
    escrowed: "Prize escrowed",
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
    closed: "This raffle is closed.",
    soldOut: "Sold out",
    remaining: "remaining",
    rerollThreshold: "Reroll threshold",
    viewResult: "View result",
    buying: "Buying...",
    yourChance: "Your chance with this many tickets",
    chanceNote: "Based on tickets sold so far plus yours. Final odds depend on total tickets sold at draw time.",
    balanceWord: "Balance",
    maxWord: "Max",
    buyErrors: {
      insufficientBalance: "Not enough balance. Top up your wallet first.",
      itemNotOpen: "This item is no longer open for purchase.",
      itemPaused: "This item is temporarily paused.",
      notEnoughTicketsRemaining: "Not enough tickets remaining -- try a smaller quantity.",
      dailyLimitExceeded: "Daily ticket-spend limit reached.",
      limitRemainingWord: "Remaining today",
      limitResetsWord: "Resets",
      generic: "Couldn't complete the purchase. Try again shortly.",
    },
  },
  draw: {
    wonSuffix: "won",
    shareWin: "Share",
    winningTicket: "Winning ticket",
    totalTickets: "Total tickets",
    drawSeed: "Draw seed",
    seedHash: "Seed hash (committed before draw)",
    transcript: "Draw transcript",
    verify: "Verify this draw",
    backToFeed: "Back to feed",
    loading: "Loading draw result...",
    notFound: "This item hasn't been drawn yet.",
    loadError: "Couldn't load the draw result. Try again shortly.",
    pending: "Draw is queued and hasn't run yet. Check back soon.",
    rerolledShort: "This draw was rerolled with fewer tickets.",
    verifyBody: "The draw seed is published with the result so the outcome can be checked against the ticket list. If a seed is missing here, the draw transcript is not complete yet.",
    anonymousWinner: "A player",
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
      topupIrr: "Toman top-up",
      ticketPurchase: "Ticket purchase",
      refund: "Refund",
      payout: "Payout",
      referralBonus: "Referral bonus",
      firstChargeBonus: "First-charge bonus",
      withdrawal: "Withdrawal",
      topupManual: "Manual top-up",
    },
    manualTopUp: "Manual top-up",
    manualTopUpDesc: "Pay outside the app, submit your receipt for review",
    starsDesc: "Pay with Telegram's native sheet",
    starsAmountLabel: "Stars amount",
    withdrawTitle: "Withdraw",
    withdrawalAmount: "Amount (USD)",
    payoutMethod: "Payout method",
    destination: "Destination",
    destinationHint: "Bank account / card / wallet address for the payout",
    requestWithdrawal: "Request withdrawal",
    withdrawalSubmitted: "Withdrawal requested. It will be reviewed manually.",
    withdrawalFailed: "Couldn't request the withdrawal. Try again shortly.",
    withdrawalsTitle: "Your withdrawals",
    noWithdrawals: "No withdrawals yet",
    invalidWithdrawal: "Enter an amount within your balance and a destination.",
    methodBank: "Bank transfer",
    methodCrypto: "Crypto wallet",
    methodOther: "Other",
    methodStars: "Telegram Stars",
    methodTon: "TON",
    tonDesc: "Send TON from your wallet, credited automatically",
    tonAmountToSend: "Amount to send",
    tonAddress: "Address",
    tonComment: "Comment",
    tonCommentWarning: "The comment is required. Without it your payment can't be matched.",
    tonOpenWallet: "Open in Tonkeeper",
    tonAutoCredit: "Send within 15 minutes to get this rate. Your balance updates a minute or two after the transfer.",
    tonCopy: "Copy",
    tonUnavailable: "TON payments are unavailable right now. Try again shortly.",
    notificationFallback: "Notification",
    statusPending: "Pending review",
    statusApproved: "Approved",
    statusRejected: "Rejected",
    statusPaid: "Paid",
    statusCancelled: "Cancelled",
    topUpsTitle: "Top-up requests",
    notificationsTitle: "Notifications",
    activityTitle: "Activity",
    unreadWord: "new",
    markRead: "Mark read",
    pendingTitle: "Pending",
    requestsTitle: "Requests",
    chooseTopUpMethod: "How do you want to top up?",
    continueWord: "Continue",
    backWord: "Back",
    doneWord: "Done",
    closeWord: "Close",
    confirmWord: "Confirm withdrawal",
    editWord: "Edit",
    maxWord: "Max",
    availableWord: "Available",
    refreshWord: "Refresh",
    withdrawZeroReason: "Your balance is $0 — top up first to withdraw.",
    starsPay: "Pay with Stars",
    starsAmountHint: "Between 1 and 100,000 Stars",
    invalidStars: "Enter between 1 and 100,000 Stars.",
    withdrawConfirmTitle: "Confirm withdrawal",
    withdrawReviewNote: "Withdrawals are reviewed manually before payout.",
    amountExceedsBalance: "That amount is more than your balance.",
    bonusLocked: "Bonus credit can be spent on tickets but not withdrawn.",
    destinationRequired: "Enter where to send the payout.",
    amountRequired: "Minimum withdrawal is $10.",
    activityEmptyBody: "Top-ups, ticket purchases and payouts will show up here.",
    topUpRequestLabel: "Top-up",
    rialTopUp: "Toman",
    rialTopUpDesc: "Pay in toman, credited in USD at the locked rate",
    usdManualTopUp: "USD manual top-up",
    rialAmountTomanLabel: "Amount (toman)",
    rialWord: "rial",
    rateLockedNote: "The exchange rate is locked when you submit and never changes afterwards. Your balance stays in USD.",
    currentRateWord: "Current rate",
    usdQuoteWord: "You receive about",
    creditedUsdWord: "USD credited",
    lockedRateWord: "Locked rate",
    quoteEstimateNote: "Estimated at the current rate — the exact USD is fixed by the locked rate on submission.",
    rialDestinationHint: "Card number / IBAN (Sheba) for the toman payout",
    usdHeldWord: "USD held",
    rialPayoutWord: "Toman payout",
    withdrawCurrencyLabel: "Payout currency",
    invalidRialAmount: "Minimum deposit is 10,000 toman; minimum withdrawal is 1,000,000 toman.",
    markAllRead: "Mark all read",
    loadMore: "Load more",
    starsIndicative: "Indicative quote — final USD is fixed when you confirm.",
    starsQuoteExpired: "This quote has expired.",
    starsRequote: "Get a new quote",
    depositLimitExceeded: "Daily deposit limit reached.",
    limitRemainingWord: "Remaining today",
    limitResetsWord: "Resets",
    starsQuote: "Quoted",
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
    kycOptional: "Optional",
    kycNotSubmitted: "Not submitted",
    kycPending: "Under review",
    kycRejected: "Needs resubmission",
    kycUnknown: "Status unavailable",
    termsUnavailable: "Terms are not published in the app yet. They will appear here once available.",
    supportUnavailable: "Support contact is not configured yet. Please check back soon.",
    limitsTitle: "Daily limits",
    limitsBody: "Optional caps you set for yourself. Leave empty for no limit.",
    dailyDepositLimit: "Daily deposit limit (USD)",
    dailyTicketSpendLimit: "Daily ticket-spend limit (USD)",
    noLimitWord: "No limit",
    usedTodayWord: "Used today",
    remainingTodayWord: "Remaining today",
    resetsWord: "Resets",
    saveLimits: "Save limits",
    clearLimits: "Clear limits",
    limitsSaved: "Limits saved.",
    limitsLoadError: "Couldn't load your limits.",
    limitInvalid: "Enter a positive amount, or leave empty for no limit.",
    limitPlaceholder: "No limit",
    replayTutorial: "Replay tutorial",
    guest: "Guest",
    memberSince: "Member since",
    viewWallet: "View wallet",
    pendingWord: "pending",
    groupAccount: "Account",
    groupPreferences: "Preferences",
    groupHelp: "Help",
    forChannelsSub: "Escrowed raffles for your Telegram channel",
    sponsorNone: "Not a sponsor yet",
    referralSub: "Invite friends, earn a share",
    invitedWord: "invited",
    kycSub: "Optional identity check",
    notifications: "Notifications",
    notificationsSub: "Choose what the bot messages you about",
    notifDrawResults: "Draw results",
    notifWalletActivity: "Wallet activity",
    notifMarketing: "Offers & news",
    replaySub: "See how Spinlet works again",
    termsSub: "Rules of every draw",
    supportSub: "Talk to the team",
    versionWord: "Version",
  },
  onboarding: {
    title: "How Spinlet works",
    skip: "Skip",
    next: "Next",
    getStarted: "Get started",
    stepLabel: "Card {current} of {total}",
    goToCard: "Go to card {n}",
    card1Title: "Pick a prize you love",
    card1Body: "Browse prizes from us and from Telegram channels you follow. Every prize lists its full value up front — no surprises.",
    card2Title: "Prize locked before sales",
    card2Body: "Sponsored prizes are escrowed before a single ticket sells. Look for the Prize escrowed badge: the money for the prize is already set aside.",
    card3Title: "Fair draw, paid to wallet",
    card3Body: "When tickets sell out or the deadline hits, the draw runs on a verifiable seed anyone can check. The winner is paid the full prize value straight to their wallet.",
    card4Title: "Top up your way",
    card4Body: "Add funds in USD, toman or TON — by manual receipt, Telegram Stars or crypto. Tickets start from $1, and you can set daily limits any time in Profile.",
    langTitle: "Choose your language",
    langBody: "Pick English or Persian. You can change it any time in Profile.",
    card5Title: "Got a channel? Run a raffle",
    card5Body: "Sponsor a prize for your audience: we hold it in escrow, sell the tickets and run the fair draw. You grow, winners get paid. Start from Profile → For channels.",
    haveChannel: "I have a channel",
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
    anonymous: "Anonymous user",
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
    manualIntro: "Pay using the instructions from support, then submit the receipt reference below. An admin reviews it manually before crediting your wallet. Do not send crypto to any old deposit address shown elsewhere.",
    amountUsdLabel: "Amount (USD)",
    methodLabel: "How did you pay?",
    bankTransfer: "Bank transfer",
    cryptoTransfer: "Crypto transfer",
    otherMethod: "Other",
    receiptReference: "Receipt / transaction reference",
    receiptHint: "Bank receipt number or transaction hash",
    noteLabel: "Note (optional)",
    submitManual: "Submit for review",
    submitting: "Submitting...",
    submittedTitle: "Submitted for review",
    submittedBody: "An admin will check your receipt and credit your wallet if it matches. This can take a while.",
    invalidAmount: "Minimum deposit is $1.",
    receiptRequired: "Enter the receipt or transaction reference.",
    submitFailed: "Couldn't submit. Check your connection and try again.",
    paymentInstructionsTitle: "Payment instructions",
  },
  kyc: {
    title: "Verification",
    back: "Back",
    intro: "Optional manual verification. It never blocks buying tickets. Takes about 2 minutes.",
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
    verifiedBody: "Your identity has been manually verified.",
    resubmitTitle: "Needs resubmission",
    resubmitBody: "Your photo was too blurry to read. Try again in good lighting.",
    resubmitCta: "Resubmit",
    documentReference: "Document reference (optional)",
    documentHint: "Attach a photo of your ID, or leave a reference an admin can check. Only submit if you are comfortable sharing it for manual review.",
    documentTooLarge: "That file is too large (max 1.5 MB).",
    invalidDob: "Enter your date of birth.",
    under18: "You must be 18 or older to verify.",
    submitFailed: "Couldn't submit. Check your connection and try again.",
    submitting: "Submitting...",
    loading: "Loading verification status...",
    reasonLabel: "Reviewer note",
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
    brand: "Spinlet",
    sharePng: "Share image",
    downloadPng: "Download PNG",
    styleWord: "Card style",
  },
  myTickets: {
    title: "My tickets",
    subtitle: "Every raffle you have entered",
    emptyHeadline: "No tickets yet",
    emptyBody: "Buy a ticket and it will show up here with its numbers.",
    browseFeed: "Browse raffles",
    loading: "Loading your tickets...",
    loadError: "Couldn't load your tickets. Try again shortly.",
    unavailable: "Ticket history isn't available yet — your purchases are still recorded in Wallet activity.",
    ticketNumbers: "Your numbers",
    drawIn: "Draw in",
    statusOpen: "In the draw",
    statusWon: "Won",
    statusLost: "Not drawn",
    statusRefunded: "Refunded",
    statusPending: "Pending",
  },
  sponsor: {
    forChannels: "For channels",
    title: "For channels",
    back: "Back",
    loading: "Loading sponsor hub...",
    loadError: "Couldn't load the sponsor hub. Try again shortly.",
    unavailable: "Sponsor campaigns aren't available yet. Check back soon.",
    refresh: "Refresh",
    introTitle: "Run a raffle for your channel",
    introBody: "We run the tickets, wallet, verifiable draw and payout. You bring your subscribers and earn a share of ticket sales.",
    introEscrow: "You deposit the prize value into escrow before the campaign goes live, so the winner is always paid.",
    introShare: "Ticket revenue first reimburses your escrow. Anything above the prize value is split 50/50 with the platform.",
    introRefund: "If the sales threshold isn't met, buyers are refunded and your escrow comes back in full.",
    channelLabel: "Your channel username or link",
    channelPlaceholder: "@yourchannel or t.me/yourchannel",
    channelInvalid: "Enter a valid channel username (letters, digits, underscores).",
    applyCta: "Apply as a sponsor",
    applying: "Submitting...",
    applyFailed: "Couldn't submit your application. Try again shortly.",
    channelProofRequired: "Add our bot as an admin of your channel, then apply again. You must be an admin of the channel yourself.",
    applySubmitted: "Application submitted.",
    verifyTitle: "Verify you run the channel",
    verifyAdmin: "Add @SpinLetbot as an admin of your channel so we can confirm you're an admin.",
    verifyCode: "Or post this verification code in your channel:",
    verifyCodeLabel: "Verification code",
    copyCode: "Copy code",
    copied: "Copied",
    statusPending: "Under review",
    statusApproved: "Approved sponsor",
    statusRejected: "Not approved",
    statusBanned: "Suspended",
    statusUnknown: "Status unknown",
    pendingBody: "Your application is being reviewed. Complete the verification step below to speed it up.",
    rejectedBody: "Your application wasn't approved. You can fix the issue and apply again.",
    bannedBody: "Your sponsor account is suspended, so new campaigns are blocked. Live campaign escrow stays protected.",
    noteLabel: "Reviewer note",
    reapplyCta: "Apply again",
    subscribersWord: "subscribers",
    campaignsRunWord: "campaigns run",
    prizesPaidWord: "prizes paid",
    viewChannel: "View channel",
    newCampaign: "New campaign",
    myCampaigns: "My campaigns",
    noCampaigns: "No campaigns yet",
    noCampaignsBody: "Request your first sponsored raffle above.",
    formTitle: "Prize title",
    formDescription: "Description",
    formPrize: "Prize value (USD)",
    formDuration: "Duration",
    daysWord: "days",
    formCategory: "Category",
    formCategoryPlaceholder: "e.g. Tech",
    formTags: "Tags",
    formTagsPlaceholder: "comma, separated, tags",
    optionalWord: "optional",
    capNote: "New sponsors can offer prizes up to $200 until their first successful draw.",
    quoteTitle: "Live quote",
    quoteTickets: "Tickets",
    quoteThreshold: "Draw threshold",
    quoteEscrowDue: "Escrow due",
    quoteTicketPrice: "Ticket price",
    outcomeSellout: "If it sells out",
    outcomeThreshold: "If it just reaches the threshold",
    outcomeRefund: "If it misses the threshold",
    outcomeSelloutBody: "Your escrow comes back plus half of the surplus above the prize.",
    outcomeThresholdBody: "Ticket revenue covers the prize, so your escrow is fully reimbursed.",
    outcomeRefundBody: "Every buyer is refunded and your escrow returns in full.",
    youReceiveWord: "You receive",
    platformWord: "Platform",
    netWord: "net",
    buyersRefundedWord: "Buyers refunded in full",
    submitCampaign: "Request campaign",
    submittingCampaign: "Submitting...",
    campaignSubmitted: "Campaign requested. We'll review it and let you know.",
    campaignFailed: "Couldn't submit the campaign. Check the form and try again.",
    errTitle: "Title must be 3-100 characters.",
    errDescription: "Description is too long (max 1000 characters).",
    errPrizeRange: "Prize must be between $10 and $1,000.",
    errPrizeCap: "That prize is above your current sponsor cap.",
    errDuration: "Duration must be 1-14 days.",
    errCategory: "Category is too long (max 40 characters).",
    errTags: "Use at most 8 short tags.",
    campaignStatusPendingReview: "Pending review",
    campaignStatusAwaitingEscrow: "Awaiting escrow",
    campaignStatusLive: "Live",
    campaignStatusPaused: "Paused",
    campaignStatusCancelled: "Cancelled",
    campaignStatusCompleted: "Completed",
    campaignStatusRefunded: "Refunded",
    campaignStatusRejected: "Rejected",
    campaignStatusExpired: "Expired",
    campaignStatusUnknown: "Unknown",
    prizeWord: "Prize",
    soldWord: "sold",
    entriesWord: "entries",
    revenueWord: "Revenue",
    earningsWord: "Your share",
    timeLeftWord: "Time left",
    escrowDueWord: "Escrow due",
    escrowExpiresIn: "Escrow window ends in",
    escrowWindowNote: "Deposit the escrow within 72 hours of approval or the campaign expires.",
    heldShareNote: "Your revenue share for this campaign is currently held. Contact support for details.",
    heldShareAmount: "Held share",
    escrowTitle: "Deposit escrow",
    escrowWallet: "Wallet balance",
    escrowManual: "Manual payment",
    escrowBalance: "Your balance",
    escrowInsufficient: "Your wallet balance doesn't cover the escrow. Top up first or pay manually.",
    escrowReceipt: "Receipt reference",
    escrowReceiptHint: "Transaction ID or receipt number for your manual payment.",
    escrowNote: "Note",
    escrowPayWallet: "Pay escrow from wallet",
    escrowSubmitManual: "Submit receipt",
    escrowSubmitting: "Submitting...",
    escrowSuccessWallet: "Escrow deposited. Your campaign will go live once confirmed.",
    escrowSuccessManual: "Receipt submitted. We'll confirm it and lock your escrow.",
    escrowFailed: "Couldn't submit the escrow payment. Try again shortly.",
    errReceipt: "Enter the receipt reference (max 120 characters).",
    errNote: "Note is too long (max 500 characters).",
    shareTitle: "Share with your channel",
    shareLinkLabel: "Campaign link",
    copyLink: "Copy link",
    copyPostEn: "Copy English post",
    copyPostFa: "Copy Persian post",
    shareCta: "Share",
    detailSponsorTitle: "Sponsored by",
    detailSubscribers: "Subscribers",
    detailCampaignsRun: "Campaigns run",
    detailPrizesPaid: "Prizes paid",
    viewSponsorProfile: "View sponsor profile",
    earningsTitle: "Earnings summary",
    totalEarned: "Total earned",
    escrowLocked: "Escrow locked",
    pendingShare: "Pending share",
    salesProgressLabel: "Ticket sales progress",
    ticketsToThreshold: "tickets to the draw threshold",
    thresholdMet: "Draw threshold reached",
    salesUnavailable: "Sales figures aren't available yet.",
    campaignsLoadError: "Couldn't load your campaigns. Try again shortly.",
    profileLoading: "Loading sponsor profile...",
    profileUnavailable: "The full sponsor profile isn't available yet. Showing what this raffle lists.",
    profileLoadError: "Couldn't load this sponsor profile. Try again shortly.",
    profileCampaigns: "Campaigns",
    profileNoCampaigns: "No campaigns listed yet",
    profileNoCampaignsBody: "This sponsor's raffles will show up here.",
    shareVariantsLabel: "Post style",
    shareVariantShort: "Short",
    shareVariantPrize: "Prize",
    shareVariantDeadline: "Deadline",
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
    ended: "پایان‌یافته",
    retry: "تلاش مجدد",
    loading: "در حال بارگذاری",
    primaryNav: "ناوبری اصلی",
  },
  tabs: { feed: "خانه", watchlist: "علاقه‌مندی‌ها", tickets: "بلیت‌های من", wallet: "کیف پول", profile: "پروفایل" },
  feed: {
    brand: "اسپینلت",
      tagline: "از کانال‌های مورد علاقه‌تان جایزه ببرید",
    liveNow: "در حال برگزاری",
    winnerWall: "دیوار برندگان",
    wonBadge: "برنده",
    heroEndingSoon: "رو به پایان",
    heroTicketPrice: "قیمت بلیت",
    heroDrawIn: "تا قرعه‌کشی",
    heroTicketsWord: "بلیت",
    heroOddsWord: "شانس",
    heroBuyButton: "خرید بلیت",
    loading: "در حال بارگذاری قرعه‌کشی‌ها...",
    loadError: "بارگذاری قرعه‌کشی‌ها با خطا مواجه شد. کمی بعد دوباره امتحان کنید.",
    empty: "در حال حاضر قرعه‌کشی فعالی نیست. کمی بعد دوباره سر بزنید.",
    searchPlaceholder: "جستجوی قرعه‌کشی…",
    sortEnding: "رو به پایان",
    sortPriceAsc: "قیمت ↑",
    sortPriceDesc: "قیمت ↓",
    sortPopular: "نزدیک به تکمیل",
    sortOdds: "بهترین شانس",
    allCategories: "همه",
    noResults: "قرعه‌کشی‌ای با جستجوی شما مطابقت ندارد.",
    clearFilters: "پاک کردن فیلترها",
    refresh: "به‌روزرسانی",
    resultsWord: "قرعه‌کشی",
    sortGroup: "مرتب‌سازی قرعه‌کشی‌ها",
    categoryGroup: "فیلتر بر اساس دسته‌بندی",
    sourceGroup: "فیلتر بر اساس اسپانسر",
    sponsoredOnly: "اسپانسری",
    noSponsored: "فعلاً قرعه‌کشی اسپانسری نیست",
    noSponsoredBody: "قرعه‌کشی‌های کانال‌ها وقتی اسپانسری کمپین راه بیندازد اینجا نمایش داده می‌شوند.",
    salesProgress: "بلیت‌های فروخته‌شده",
  },
  itemCard: {
    perTicket: "/بلیت",
    toman: "تومان",
    sold: "فروخته شده",
    addToWatchlist: "افزودن به علاقه‌مندی‌ها",
    removeFromWatchlist: "حذف از علاقه‌مندی‌ها",
    ticketsLeftWord: "باقی مانده",
    almostFull: "نزدیک به تکمیل",
    sponsored: "اسپانسری",
    escrowed: "جایزه سپرده‌شده",
  },
  watchlist: {
    title: "علاقه‌مندی‌ها",
    savedLabel: "قرعه‌کشی‌های ذخیره‌شده",
    emptyHeadline: "هنوز چیزی ذخیره نشده",
    emptyBody: "قرعه‌کشی‌هایی که ذخیره می‌کنید اینجا نمایش داده می‌شوند.",
    browseFeed: "مشاهدهٔ قرعه‌کشی‌ها",
    loading: "در حال بارگذاری علاقه‌مندی‌ها...",
    loadError: "بارگذاری علاقه‌مندی‌ها با خطا مواجه شد. کمی بعد دوباره امتحان کنید.",
  },
  itemDetail: {
    itemValue: "ارزش جایزه",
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
    notFound: "قرعه‌کشی پیدا نشد",
    loadError: "بارگذاری این قرعه‌کشی با خطا مواجه شد.",
    paused: "متوقف شده",
    temporarilyPaused: "موقتاً متوقف شده",
    closed: "این قرعه‌کشی بسته شده است.",
    soldOut: "تمام شده",
    remaining: "باقی مانده",
    rerollThreshold: "حد نصاب قرعه‌کشی",
    viewResult: "مشاهده نتیجه",
    buying: "در حال خرید...",
    yourChance: "شانس شما با این تعداد بلیت",
    chanceNote: "بر اساس بلیت‌های فروخته‌شده تا کنون به‌علاوه بلیت‌های شما. شانس نهایی به مجموع بلیت‌های فروخته‌شده هنگام قرعه‌کشی بستگی دارد.",
    balanceWord: "موجودی",
    maxWord: "حداکثر",
    buyErrors: {
      insufficientBalance: "موجودی کافی نیست. ابتدا کیف پول خود را شارژ کنید.",
      itemNotOpen: "این قرعه‌کشی دیگر برای خرید باز نیست.",
      itemPaused: "این قرعه‌کشی موقتاً متوقف شده است.",
      notEnoughTicketsRemaining: "بلیت کافی باقی نمانده -- تعداد کمتری امتحان کنید.",
      dailyLimitExceeded: "به سقف روزانه خرید بلیت رسیده‌اید.",
      limitRemainingWord: "باقی‌مانده امروز",
      limitResetsWord: "بازنشانی",
      generic: "خرید انجام نشد. کمی بعد دوباره امتحان کنید.",
    },
  },
  draw: {
    wonSuffix: "برنده شد",
    shareWin: "اشتراک‌گذاری",
    winningTicket: "بلیت برنده",
    totalTickets: "مجموع بلیت‌ها",
    drawSeed: "کلید تصادفی قرعه‌کشی",
    seedHash: "هش کلید (ثبت‌شده پیش از قرعه‌کشی)",
    transcript: "صورت‌جلسه قرعه‌کشی",
    verify: "بررسی این قرعه‌کشی",
    backToFeed: "بازگشت به قرعه‌کشی‌ها",
    loading: "در حال بارگذاری نتیجه قرعه‌کشی...",
    notFound: "این قرعه‌کشی هنوز انجام نشده است.",
    loadError: "بارگذاری نتیجه قرعه‌کشی با خطا مواجه شد. کمی بعد دوباره امتحان کنید.",
    pending: "قرعه‌کشی در صف است و هنوز انجام نشده. کمی بعد دوباره سر بزنید.",
    rerolledShort: "این قرعه‌کشی با تعداد بلیت کمتر برگزار شد.",
    verifyBody: "کلید تصادفی همراه نتیجه منتشر می‌شود تا نتیجه با فهرست بلیت‌ها قابل بررسی باشد. اگر کلیدی اینجا نیست، صورت‌جلسه قرعه‌کشی هنوز کامل نیست.",
    anonymousWinner: "یک بازیکن",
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
      withdrawal: "برداشت",
      topupManual: "شارژ دستی",
    },
    manualTopUp: "شارژ دستی",
    manualTopUpDesc: "خارج از برنامه پرداخت کنید و رسید را برای بررسی ارسال کنید",
    starsDesc: "پرداخت با صفحه پرداخت تلگرام",
    starsAmountLabel: "مقدار استارز",
    withdrawTitle: "برداشت",
    withdrawalAmount: "مبلغ (دلار)",
    payoutMethod: "روش پرداخت",
    destination: "مقصد",
    destinationHint: "شماره حساب / کارت / آدرس کیف پول برای پرداخت",
    requestWithdrawal: "درخواست برداشت",
    withdrawalSubmitted: "درخواست برداشت ثبت شد و به‌صورت دستی بررسی می‌شود.",
    withdrawalFailed: "ثبت درخواست برداشت انجام نشد. کمی بعد دوباره امتحان کنید.",
    withdrawalsTitle: "برداشت‌های شما",
    noWithdrawals: "هنوز برداشتی ثبت نشده",
    invalidWithdrawal: "مبلغی در حد موجودی و یک مقصد وارد کنید.",
    methodBank: "انتقال بانکی",
    methodCrypto: "کیف پول ارز دیجیتال",
    methodOther: "سایر",
    methodStars: "استارز تلگرام",
    methodTon: "تون (TON)",
    tonDesc: "تون را از کیف پول خود بفرستید، خودکار شارژ می‌شود",
    tonAmountToSend: "مبلغ ارسالی",
    tonAddress: "آدرس",
    tonComment: "کامنت (Memo)",
    tonCommentWarning: "نوشتن کامنت الزامی است. بدون آن پرداخت شما شناسایی نمی‌شود.",
    tonOpenWallet: "باز کردن در Tonkeeper",
    tonAutoCredit: "برای دریافت همین نرخ تا ۱۵ دقیقه ارسال کنید. موجودی شما یک تا دو دقیقه پس از انتقال به‌روز می‌شود.",
    tonCopy: "کپی",
    tonUnavailable: "پرداخت با تون فعلاً در دسترس نیست. کمی بعد دوباره تلاش کنید.",
    notificationFallback: "اعلان",
    statusPending: "در انتظار بررسی",
    statusApproved: "تأیید شده",
    statusRejected: "رد شده",
    statusPaid: "پرداخت شده",
    statusCancelled: "لغو شده",
    topUpsTitle: "درخواست‌های شارژ",
    notificationsTitle: "اعلان‌ها",
    activityTitle: "فعالیت‌ها",
    unreadWord: "جدید",
    markRead: "علامت‌گذاری به‌عنوان خوانده‌شده",
    pendingTitle: "در انتظار",
    requestsTitle: "درخواست‌ها",
    chooseTopUpMethod: "چطور می‌خواهید حساب را شارژ کنید؟",
    continueWord: "ادامه",
    backWord: "بازگشت",
    doneWord: "تمام",
    closeWord: "بستن",
    confirmWord: "تأیید برداشت",
    editWord: "ویرایش",
    maxWord: "حداکثر",
    availableWord: "موجودی قابل برداشت",
    refreshWord: "به‌روزرسانی",
    withdrawZeroReason: "موجودی شما صفر است — برای برداشت ابتدا حساب را شارژ کنید.",
    starsPay: "پرداخت با استارز",
    starsAmountHint: "بین ۱ تا ۱۰۰٬۰۰۰ استارز",
    invalidStars: "مقداری بین ۱ تا ۱۰۰٬۰۰۰ استارز وارد کنید.",
    withdrawConfirmTitle: "تأیید برداشت",
    withdrawReviewNote: "درخواست‌های برداشت پیش از پرداخت به‌صورت دستی بررسی می‌شوند.",
    amountExceedsBalance: "این مبلغ بیشتر از موجودی شماست.",
    bonusLocked: "اعتبار هدیه فقط برای خرید بلیت است و قابل برداشت نیست.",
    destinationRequired: "مقصد پرداخت را وارد کنید.",
    amountRequired: "حداقل برداشت ۱۰ دلار است.",
    activityEmptyBody: "شارژها، خرید بلیت‌ها و پرداخت‌ها اینجا نمایش داده می‌شوند.",
    topUpRequestLabel: "شارژ",
    rialTopUp: "تومان",
    rialTopUpDesc: "پرداخت با تومان، شارژ دلاری با نرخ قفل‌شده",
    usdManualTopUp: "شارژ دستی دلاری",
    rialAmountTomanLabel: "مبلغ (تومان)",
    rialWord: "ریال",
    rateLockedNote: "نرخ ارز هنگام ارسال درخواست قفل می‌شود و بعد از آن هرگز تغییر نمی‌کند. موجودی شما دلاری می‌ماند.",
    currentRateWord: "نرخ فعلی",
    usdQuoteWord: "حدوداً دریافت می‌کنید",
    creditedUsdWord: "دلار شارژشده",
    lockedRateWord: "نرخ قفل‌شده",
    quoteEstimateNote: "برآورد با نرخ فعلی است — مبلغ دقیق دلاری با نرخ قفل‌شده هنگام ارسال ثابت می‌شود.",
    rialDestinationHint: "شماره کارت / شبا برای پرداخت تومانی",
    usdHeldWord: "دلار نگه‌داشته‌شده",
    rialPayoutWord: "پرداخت تومانی",
    withdrawCurrencyLabel: "ارز پرداخت",
    invalidRialAmount: "حداقل واریز ۱۰٬۰۰۰ تومان و حداقل برداشت ۱٬۰۰۰٬۰۰۰ تومان است.",
    markAllRead: "علامت‌گذاری همه به‌عنوان خوانده‌شده",
    loadMore: "نمایش بیشتر",
    starsIndicative: "نرخ تقریبی است — مبلغ دقیق دلاری هنگام تأیید ثابت می‌شود.",
    starsQuoteExpired: "این نرخ منقضی شده است.",
    starsRequote: "دریافت نرخ جدید",
    depositLimitExceeded: "به سقف روزانه واریز رسیده‌اید.",
    limitRemainingWord: "باقی‌مانده امروز",
    limitResetsWord: "بازنشانی",
    starsQuote: "نرخ اعلام‌شده",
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
    kycOptional: "اختیاری",
    kycNotSubmitted: "ارسال نشده",
    kycPending: "در حال بررسی",
    kycRejected: "نیاز به ارسال مجدد",
    kycUnknown: "وضعیت در دسترس نیست",
    termsUnavailable: "قوانین هنوز در برنامه منتشر نشده است و پس از آماده شدن اینجا نمایش داده می‌شود.",
    supportUnavailable: "راه تماس با پشتیبانی هنوز تنظیم نشده است. کمی بعد دوباره سر بزنید.",
    limitsTitle: "سقف‌های روزانه",
    limitsBody: "سقف‌های اختیاری که خودتان تعیین می‌کنید. اگر سقفی نمی‌خواهید، خالی بگذارید.",
    dailyDepositLimit: "سقف واریز روزانه (دلار)",
    dailyTicketSpendLimit: "سقف خرید بلیت روزانه (دلار)",
    noLimitWord: "بدون سقف",
    usedTodayWord: "استفاده امروز",
    remainingTodayWord: "باقی‌مانده امروز",
    resetsWord: "بازنشانی",
    saveLimits: "ذخیره سقف‌ها",
    clearLimits: "حذف سقف‌ها",
    limitsSaved: "سقف‌ها ذخیره شد.",
    limitsLoadError: "بارگذاری سقف‌ها انجام نشد.",
    limitInvalid: "مبلغی مثبت وارد کنید یا اگر سقفی نمی‌خواهید، خالی بگذارید.",
    limitPlaceholder: "بدون سقف",
    replayTutorial: "تماشای دوباره آموزش",
    guest: "مهمان",
    memberSince: "عضو از",
    viewWallet: "مشاهده کیف پول",
    pendingWord: "در انتظار",
    groupAccount: "حساب",
    groupPreferences: "تنظیمات",
    groupHelp: "پشتیبانی",
    forChannelsSub: "قرعه‌کشی با جایزه تضمین‌شده برای کانال تلگرام شما",
    sponsorNone: "هنوز اسپانسر نیستید",
    referralSub: "دوستان را دعوت کنید و سهم بگیرید",
    invitedWord: "دعوت‌شده",
    kycSub: "احراز هویت اختیاری",
    notifications: "اعلان‌ها",
    notificationsSub: "انتخاب کنید ربات درباره چه چیزهایی پیام بدهد",
    notifDrawResults: "نتایج قرعه‌کشی",
    notifWalletActivity: "فعالیت کیف پول",
    notifMarketing: "پیشنهادها و اخبار",
    replaySub: "مرور دوباره نحوه کار اسپینلت",
    termsSub: "قوانین همه قرعه‌کشی‌ها",
    supportSub: "گفتگو با تیم پشتیبانی",
    versionWord: "نسخه",
  },
  onboarding: {
    title: "اسپینلت چطور کار می‌کند",
    skip: "رد کردن",
    next: "بعدی",
    getStarted: "شروع کنیم",
    stepLabel: "کارت {current} از {total}",
    goToCard: "رفتن به کارت {n}",
    card1Title: "جایزه‌ای را انتخاب کنید که دوستش دارید",
    card1Body: "جایزه‌های ما و کانال‌های تلگرامی‌ای را که دنبال می‌کنید ببینید. ارزش کامل هر جایزه از ابتدا مشخص است؛ بدون غافلگیری.",
    card2Title: "جایزه پیش از فروش قفل می‌شود",
    card2Body: "جایزه‌های اسپانسری پیش از فروش اولین بلیت سپرده می‌شوند. نشان «جایزه سپرده‌شده» یعنی پول جایزه از قبل کنار گذاشته شده است.",
    card3Title: "قرعه‌کشی منصفانه، پرداخت به کیف پول",
    card3Body: "با فروش کامل بلیت‌ها یا رسیدن مهلت، قرعه‌کشی با کلید تصادفیِ منتشرشده انجام می‌شود تا همه بتوانند نتیجه را بررسی کنند. ارزش کامل جایزه مستقیم به کیف پول برنده واریز می‌شود.",
    card4Title: "به روش خودتان شارژ کنید",
    card4Body: "با دلار، تومان یا TON شارژ کنید؛ با رسید دستی، استارز تلگرام یا کریپتو. بلیت‌ها از ۱ دلار شروع می‌شوند و هر وقت خواستید می‌توانید در پروفایل سقف روزانه تعیین کنید.",
    langTitle: "زبان‌تان را انتخاب کنید",
    langBody: "انگلیسی یا فارسی را انتخاب کنید. هر وقت خواستید در پروفایل عوضش کنید.",
    card5Title: "کانال دارید؟ قرعه‌کشی برگزار کنید",
    card5Body: "برای مخاطبان‌تان جایزه اسپانسر کنید: ما آن را سپرده نگه می‌داریم، بلیت می‌فروشیم و قرعه‌کشی منصفانه را اجرا می‌کنیم. از پروفایل ← برای کانال‌ها شروع کنید.",
    haveChannel: "کانال دارم",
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
    noReferrals: "هنوز کسی را معرفی نکرده‌اید. لینک خود را به اشتراک بگذارید.",
    joinedWord: "عضو شد",
    toppedUpWord: "شارژ کرد",
    loading: "در حال بارگذاری آمار معرفی...",
    loadError: "بارگذاری آمار معرفی با خطا مواجه شد. کمی بعد دوباره امتحان کنید.",
    anonymous: "کاربر ناشناس",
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
    manualIntro: "طبق راهنمای پشتیبانی پرداخت کنید، سپس شماره رسید را در زیر ارسال کنید. مدیر آن را به‌صورت دستی بررسی می‌کند و سپس کیف پول شما شارژ می‌شود. به آدرس‌های واریزی که جای دیگری دیده‌اید ارز دیجیتال نفرستید.",
    amountUsdLabel: "مبلغ (دلار)",
    methodLabel: "چطور پرداخت کردید؟",
    bankTransfer: "انتقال بانکی",
    cryptoTransfer: "انتقال ارز دیجیتال",
    otherMethod: "سایر",
    receiptReference: "شماره رسید / تراکنش",
    receiptHint: "شماره رسید بانکی یا هش تراکنش",
    noteLabel: "توضیح (اختیاری)",
    submitManual: "ارسال برای بررسی",
    submitting: "در حال ارسال...",
    submittedTitle: "برای بررسی ارسال شد",
    submittedBody: "مدیر رسید شما را بررسی می‌کند و در صورت تطابق، کیف پول شما شارژ می‌شود. این کار ممکن است کمی طول بکشد.",
    invalidAmount: "حداقل واریز ۱ دلار است.",
    receiptRequired: "شماره رسید یا تراکنش را وارد کنید.",
    submitFailed: "ارسال انجام نشد. اتصال خود را بررسی و دوباره امتحان کنید.",
    paymentInstructionsTitle: "راهنمای پرداخت",
  },
  kyc: {
    title: "احراز هویت",
    back: "بازگشت",
    intro: "احراز هویت دستی و اختیاری است و هرگز مانع خرید بلیت نمی‌شود. حدود ۲ دقیقه طول می‌کشد.",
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
    verifiedBody: "هویت شما به‌صورت دستی تأیید شده است.",
    resubmitTitle: "نیاز به ارسال مجدد",
    resubmitBody: "عکس شما برای خواندن خیلی تار بود. در نور مناسب دوباره امتحان کنید.",
    resubmitCta: "ارسال مجدد",
    documentReference: "مرجع مدرک (اختیاری)",
    documentHint: "عکس مدرک خود را پیوست کنید یا مرجعی بگذارید که مدیر بتواند بررسی کند. فقط اگر با ارسال آن برای بررسی دستی مشکلی ندارید، آن را بفرستید.",
    documentTooLarge: "حجم فایل زیاد است (حداکثر ۱٫۵ مگابایت).",
    invalidDob: "تاریخ تولد خود را وارد کنید.",
    under18: "برای احراز هویت باید ۱۸ سال یا بیشتر داشته باشید.",
    submitFailed: "ارسال انجام نشد. اتصال خود را بررسی و دوباره امتحان کنید.",
    submitting: "در حال ارسال...",
    loading: "در حال بارگذاری وضعیت احراز هویت...",
    reasonLabel: "یادداشت بررسی‌کننده",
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
    refundBody: "این قرعه‌کشی به حد نصاب نرسید، بنابراین مبلغ به کیف پول شما بازگردانده شد.",
    refundAmountLabel: "مبلغ بازگشتی",
    yourTicketsLabel: "بلیت‌های شما",
    soldVsNeededLabel: "فروخته‌شده / موردنیاز",
    rerollHeadline: "قرعه‌کشی با بلیت کمتر ادامه می‌یابد",
    rerollBody: "بلیت کافی برای رسیدن به هدف فروخته نشد، اما شانس همه بهتر شد.",
    originalOddsLabel: "شانس اولیه",
    newOddsLabel: "شانس جدید",
    backToFeed: "بازگشت به قرعه‌کشی‌ها",
    loading: "در حال بارگذاری نتیجه...",
    notFound: "هنوز نتیجه‌ای برای این قرعه‌کشی وجود ندارد.",
    loadError: "بارگذاری این نتیجه با خطا مواجه شد. کمی بعد دوباره امتحان کنید.",
  },
  share: {
    purchaseCaption: "همین الان در قرعه‌کشی شرکت کردم!",
    winCaption: "همین الان برنده شدم!",
    oddsWord: "شانس",
    brand: "اسپینلت",
    sharePng: "اشتراک‌گذاری تصویر",
    downloadPng: "دانلود PNG",
    styleWord: "سبک کارت",
  },
  myTickets: {
    title: "بلیت‌های من",
    subtitle: "همه قرعه‌کشی‌هایی که در آن‌ها شرکت کرده‌اید",
    emptyHeadline: "هنوز بلیتی ندارید",
    emptyBody: "بلیت بخرید تا با شماره‌هایش اینجا نمایش داده شود.",
    browseFeed: "مشاهدهٔ قرعه‌کشی‌ها",
    loading: "در حال بارگذاری بلیت‌های شما...",
    loadError: "بارگذاری بلیت‌ها با خطا مواجه شد. کمی بعد دوباره امتحان کنید.",
    unavailable: "سابقه بلیت‌ها هنوز در دسترس نیست — خریدهای شما در فعالیت‌های کیف پول ثبت می‌شود.",
    ticketNumbers: "شماره‌های شما",
    drawIn: "تا قرعه‌کشی",
    statusOpen: "در انتظار قرعه‌کشی",
    statusWon: "برنده",
    statusLost: "برنده نشد",
    statusRefunded: "بازپرداخت شد",
    statusPending: "در انتظار",
  },
  sponsor: {
    forChannels: "برای کانال‌ها",
    title: "برای کانال‌ها",
    back: "بازگشت",
    loading: "در حال بارگذاری بخش اسپانسر...",
    loadError: "بارگذاری بخش اسپانسر انجام نشد. کمی بعد دوباره امتحان کنید.",
    unavailable: "کمپین‌های اسپانسری هنوز در دسترس نیستند. به‌زودی سر بزنید.",
    refresh: "به‌روزرسانی",
    introTitle: "برای کانال خود قرعه‌کشی برگزار کنید",
    introBody: "بلیت، کیف پول، قرعه‌کشی شفاف و پرداخت جایزه با ماست. شما مشترکانتان را می‌آورید و از فروش بلیت سهم می‌برید.",
    introEscrow: "مبلغ جایزه را پیش از شروع کمپین نزد ما سپرده می‌گذارید تا پرداخت به برنده همیشه تضمین‌شده باشد.",
    introShare: "درآمد بلیت‌ها اول سپرده شما را برمی‌گرداند و هر مبلغ بالاتر از ارزش جایزه، نصف‌نصف با پلتفرم تقسیم می‌شود.",
    introRefund: "اگر فروش به حد نصاب نرسد، پول خریداران برگردانده می‌شود و سپردهٔ شما کامل برمی‌گردد.",
    channelLabel: "نام کاربری یا لینک کانال شما",
    channelPlaceholder: "@yourchannel یا t.me/yourchannel",
    channelInvalid: "یک نام کاربری معتبر کانال وارد کنید (حروف، عدد و زیرخط).",
    applyCta: "درخواست اسپانسری",
    applying: "در حال ارسال...",
    applyFailed: "ارسال درخواست انجام نشد. کمی بعد دوباره امتحان کنید.",
    channelProofRequired: "ربات ما را مدیر کانال خود کنید و دوباره درخواست دهید. خودتان هم باید مدیر کانال باشید.",
    applySubmitted: "درخواست ارسال شد.",
    verifyTitle: "تأیید کنید که مدیر کانال هستید",
    verifyAdmin: "ربات @SpinLetbot را به‌عنوان مدیر به کانال خود اضافه کنید تا مدیر بودن شما تأیید شود.",
    verifyCode: "یا این کد تأیید را در کانال خود منتشر کنید:",
    verifyCodeLabel: "کد تأیید",
    copyCode: "کپی کد",
    copied: "کپی شد",
    statusPending: "در حال بررسی",
    statusApproved: "اسپانسر تأییدشده",
    statusRejected: "تأیید نشد",
    statusBanned: "تعلیق‌شده",
    statusUnknown: "وضعیت نامشخص",
    pendingBody: "درخواست شما در حال بررسی است. مرحله تأیید زیر را کامل کنید تا سریع‌تر شود.",
    rejectedBody: "درخواست شما تأیید نشد. می‌توانید مشکل را برطرف و دوباره درخواست دهید.",
    bannedBody: "حساب اسپانسری شما تعلیق شده و کمپین جدید ممکن نیست. سپرده کمپین‌های فعال همچنان محافظت می‌شود.",
    noteLabel: "یادداشت بررسی‌کننده",
    reapplyCta: "درخواست دوباره",
    subscribersWord: "مشترک",
    campaignsRunWord: "کمپین برگزار‌شده",
    prizesPaidWord: "جایزه پرداخت‌شده",
    viewChannel: "مشاهده کانال",
    newCampaign: "کمپین جدید",
    myCampaigns: "کمپین‌های من",
    noCampaigns: "هنوز کمپینی ندارید",
    noCampaignsBody: "اولین قرعه‌کشی اسپانسری خود را از بالا درخواست دهید.",
    formTitle: "عنوان جایزه",
    formDescription: "توضیحات",
    formPrize: "ارزش جایزه (دلار)",
    formDuration: "مدت",
    daysWord: "روز",
    formCategory: "دسته‌بندی",
    formCategoryPlaceholder: "مثلاً فناوری",
    formTags: "برچسب‌ها",
    formTagsPlaceholder: "برچسب‌ها با ویرگول جدا شوند",
    optionalWord: "اختیاری",
    capNote: "اسپانسرهای جدید تا اولین قرعه‌کشی موفق می‌توانند جایزه تا ۲۰۰ دلار پیشنهاد دهند.",
    quoteTitle: "برآورد زنده",
    quoteTickets: "بلیت‌ها",
    quoteThreshold: "حد نصاب قرعه‌کشی",
    quoteEscrowDue: "سپرده قابل پرداخت",
    quoteTicketPrice: "قیمت بلیت",
    outcomeSellout: "اگر همه بلیت‌ها فروخته شود",
    outcomeThreshold: "اگر دقیقاً به حد نصاب برسد",
    outcomeRefund: "اگر به حد نصاب نرسد",
    outcomeSelloutBody: "سپرده شما برمی‌گردد و نصف مبلغ بالاتر از ارزش جایزه هم سهم شماست.",
    outcomeThresholdBody: "درآمد بلیت‌ها ارزش جایزه را پوشش می‌دهد و سپرده شما کامل برمی‌گردد.",
    outcomeRefundBody: "مبلغ همه خریداران برگردانده می‌شود و سپرده شما کامل برمی‌گردد.",
    youReceiveWord: "دریافتی شما",
    platformWord: "پلتفرم",
    netWord: "خالص",
    buyersRefundedWord: "بازپرداخت کامل به خریداران",
    submitCampaign: "درخواست کمپین",
    submittingCampaign: "در حال ارسال...",
    campaignSubmitted: "درخواست کمپین ثبت شد. آن را بررسی و نتیجه را اعلام می‌کنیم.",
    campaignFailed: "ارسال کمپین انجام نشد. فرم را بررسی و دوباره امتحان کنید.",
    errTitle: "عنوان باید بین ۳ تا ۱۰۰ نویسه باشد.",
    errDescription: "توضیحات خیلی طولانی است (حداکثر ۱۰۰۰ نویسه).",
    errPrizeRange: "جایزه باید بین ۱۰ تا ۱۰۰۰ دلار باشد.",
    errPrizeCap: "این جایزه از سقف فعلی اسپانسری شما بالاتر است.",
    errDuration: "مدت باید بین ۱ تا ۱۴ روز باشد.",
    errCategory: "دسته‌بندی خیلی طولانی است (حداکثر ۴۰ نویسه).",
    errTags: "حداکثر ۸ برچسب کوتاه استفاده کنید.",
    campaignStatusPendingReview: "در انتظار بررسی",
    campaignStatusAwaitingEscrow: "در انتظار سپرده",
    campaignStatusLive: "فعال",
    campaignStatusPaused: "متوقف‌شده",
    campaignStatusCancelled: "لغوشده",
    campaignStatusCompleted: "پایان‌یافته",
    campaignStatusRefunded: "بازپرداخت‌شده",
    campaignStatusRejected: "ردشده",
    campaignStatusExpired: "منقضی‌شده",
    campaignStatusUnknown: "نامشخص",
    prizeWord: "جایزه",
    soldWord: "فروخته‌شده",
    entriesWord: "شرکت‌کننده",
    revenueWord: "درآمد",
    earningsWord: "سهم شما",
    timeLeftWord: "زمان باقی‌مانده",
    escrowDueWord: "سپرده قابل پرداخت",
    escrowExpiresIn: "زمان باقی‌مانده برای واریز سپرده",
    escrowWindowNote: "سپرده را ظرف ۷۲ ساعت از تأیید واریز کنید وگرنه کمپین منقضی می‌شود.",
    heldShareNote: "سهم درآمد شما از این کمپین فعلاً نگه داشته شده است. برای جزئیات با پشتیبانی تماس بگیرید.",
    heldShareAmount: "سهم نگه‌داشته‌شده",
    escrowTitle: "واریز سپرده",
    escrowWallet: "موجودی کیف پول",
    escrowManual: "پرداخت دستی",
    escrowBalance: "موجودی شما",
    escrowInsufficient: "موجودی کیف پول شما برای سپرده کافی نیست. اول شارژ کنید یا دستی پرداخت کنید.",
    escrowReceipt: "شماره رسید",
    escrowReceiptHint: "شناسه تراکنش یا شماره رسید پرداخت دستی شما.",
    escrowNote: "یادداشت",
    escrowPayWallet: "پرداخت سپرده از کیف پول",
    escrowSubmitManual: "ارسال رسید",
    escrowSubmitting: "در حال ارسال...",
    escrowSuccessWallet: "سپرده واریز شد. کمپین شما پس از تأیید فعال می‌شود.",
    escrowSuccessManual: "رسید ارسال شد. آن را تأیید و سپرده شما را قفل می‌کنیم.",
    escrowFailed: "ارسال پرداخت سپرده انجام نشد. کمی بعد دوباره امتحان کنید.",
    errReceipt: "شماره رسید را وارد کنید (حداکثر ۱۲۰ نویسه).",
    errNote: "یادداشت خیلی طولانی است (حداکثر ۵۰۰ نویسه).",
    shareTitle: "در کانال خود به اشتراک بگذارید",
    shareLinkLabel: "لینک کمپین",
    copyLink: "کپی لینک",
    copyPostEn: "کپی متن انگلیسی",
    copyPostFa: "کپی متن فارسی",
    shareCta: "اشتراک‌گذاری",
    detailSponsorTitle: "اسپانسر",
    detailSubscribers: "مشترکان",
    detailCampaignsRun: "کمپین‌های برگزار‌شده",
    detailPrizesPaid: "جوایز پرداخت‌شده",
    viewSponsorProfile: "مشاهده پروفایل اسپانسر",
    earningsTitle: "خلاصه درآمد",
    totalEarned: "مجموع درآمد",
    escrowLocked: "سپرده قفل‌شده",
    pendingShare: "سهم در انتظار",
    salesProgressLabel: "پیشرفت فروش بلیت",
    ticketsToThreshold: "بلیت تا حد نصاب قرعه‌کشی",
    thresholdMet: "به حد نصاب قرعه‌کشی رسید",
    salesUnavailable: "آمار فروش هنوز در دسترس نیست.",
    campaignsLoadError: "بارگذاری کمپین‌های شما انجام نشد. کمی بعد دوباره امتحان کنید.",
    profileLoading: "در حال بارگذاری پروفایل اسپانسر...",
    profileUnavailable: "پروفایل کامل اسپانسر هنوز در دسترس نیست. اطلاعات همین قرعه‌کشی نمایش داده می‌شود.",
    profileLoadError: "بارگذاری پروفایل این اسپانسر انجام نشد. کمی بعد دوباره امتحان کنید.",
    profileCampaigns: "کمپین‌ها",
    profileNoCampaigns: "هنوز کمپینی ثبت نشده است",
    profileNoCampaignsBody: "قرعه‌کشی‌های این اسپانسر اینجا نمایش داده می‌شوند.",
    shareVariantsLabel: "سبک متن",
    shareVariantShort: "کوتاه",
    shareVariantPrize: "جایزه",
    shareVariantDeadline: "مهلت",
  },
};

export const DICTS: Record<Language, Strings> = { en, fa };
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

  const firstLanguageSync = useRef(true);
  useEffect(() => {
    document.documentElement.dir = dir;
    document.documentElement.lang = language;
    window.localStorage.setItem(STORAGE_KEY, language);
    // Sync explicit toggle to backend so notifications localize (27 Dec 2026).
    // Skip initial mount: stored/default value is not an explicit choice.
    if (firstLanguageSync.current) {
      firstLanguageSync.current = false;
      return;
    }
    void apiFetch("/api/me/language", {
      method: "PUT",
      body: { language },
    }).catch(() => undefined);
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
