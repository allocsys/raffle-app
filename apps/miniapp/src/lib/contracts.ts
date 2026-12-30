// Normalizers for Charlie's backend contracts (27 Dec 2026 alignment).
// Canonical shapes are handled exactly; a few legacy aliases are tolerated so
// a rolling deploy does not blank a screen.

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}
function num(value: unknown, fallback = 0): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}
function str(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

export interface WatchlistPayload {
  itemIds: string[];
  items: Record<string, unknown>[];
}

/** GET /api/watchlist -> { itemIds, items[] } */
export function normalizeWatchlist(data: unknown): WatchlistPayload {
  const raw = asRecord(data);
  const items = Array.isArray(raw.items)
    ? (raw.items.filter((i) => i && typeof i === "object") as Record<string, unknown>[])
    : [];
  const ids = Array.isArray(raw.itemIds) ? raw.itemIds.map(String) : [];
  for (const item of items) {
    const id = item.id != null ? String(item.id) : "";
    if (id && !ids.includes(id)) ids.push(id);
  }
  return { itemIds: ids, items };
}

export interface ReferralPayload {
  referralCode: string;
  referralLink: string;
  referredCount: number;
  earnedUsd: number;
  freeTickets: number;
  qualifiedFriends: number;
  friendsPerFreeTicket: number;
  referredUsers: Array<{
    id: string;
    username: string | null;
    firstName: string | null;
    hasActivity: boolean;
  }>;
}

/** GET /api/referral -> { referralCode, referralLink, referredCount, earnedUsd, referredUsers } */
export function normalizeReferral(data: unknown): ReferralPayload {
  const raw = asRecord(data);
  const users = Array.isArray(raw.referredUsers) ? raw.referredUsers : [];
  return {
    referralCode: str(raw.referralCode) ?? str(raw.code) ?? "",
    referralLink: str(raw.referralLink) ?? str(raw.link) ?? "",
    referredCount: num(raw.referredCount, users.length),
    earnedUsd: num(raw.earnedUsd),
    freeTickets: num(raw.freeTickets),
    qualifiedFriends: num(raw.qualifiedFriends),
    friendsPerFreeTicket: num(raw.friendsPerFreeTicket, 5) || 5,
    referredUsers: users.map((entry, i: number) => { const u = asRecord(entry); return {
      id: String(u.id ?? i),
      username: typeof u.username === "string" ? u.username : null,
      firstName:
        typeof u.firstName === "string"
          ? u.firstName
          : typeof u.first_name === "string"
            ? u.first_name
            : null,
      hasActivity: Boolean(u.hasActivity ?? u.has_activity),
    }; }),
  };
}

export interface WinnerPayload {
  id: string;
  /** Item the draw belongs to, when the backend sends it (E3 reveal replay). */
  itemId?: string;
  name: string;
  itemWon: string;
}

/** GET /api/winners (auth-required) -> { winners: [...] } */
export function normalizeWinners(data: unknown): WinnerPayload[] {
  const raw = asRecord(data);
  const list = Array.isArray(raw.winners) ? raw.winners : Array.isArray(data) ? data : [];
  return list.map((entry, i: number) => { const w = asRecord(entry); return {
    id: String(w.drawId ?? w.id ?? i),
    itemId: w.itemId != null || w.item_id != null ? String(w.itemId ?? w.item_id) : undefined,
    name: String(w.winnerName ?? w.name ?? w.winnerFirstName ?? ""),
    itemWon: String(w.itemTitle ?? w.itemWon ?? w.title ?? ""),
  }; });
}

export interface NotificationPayload {
  id: string;
  type?: string;
  title: string;
  body?: string;
  status?: string;
  read: boolean;
  readAt?: string | number;
  createdAt?: string | number;
}

export interface NotificationsPage {
  notifications: NotificationPayload[];
  unreadCount: number;
  nextCursor: string | null;
}

/** GET /api/wallet/notifications?limit=&cursor= ->
 *  { notifications:[{id,type,title,body,status,metadata,read,readAt,createdAt}],
 *    unreadCount, nextCursor } (bare array / legacy shapes tolerated) */
export function normalizeNotificationsPage(data: unknown): NotificationsPage {
  const raw = asRecord(data);
  const list = Array.isArray(raw.notifications)
    ? raw.notifications
    : Array.isArray(raw.items)
      ? raw.items
      : Array.isArray(data)
        ? data
        : [];
  const notifications = list
    .map((entry, i: number) => { const n = asRecord(entry); return {
      id: String(n.id ?? i),
      type: str(n.type),
      // Raw `type` (e.g. "draw_won") is not user copy — leave title empty and
      // let the UI show a localized fallback instead of leaking the code.
      title: String(n.title ?? n.message ?? ""),
      body: str(n.body) ?? (n.title ? str(n.message) : undefined),
      status: str(n.status),
      read: n.read === true || n.readAt != null,
      readAt: (n.readAt ?? n.read_at) as string | number | undefined,
      createdAt: (n.createdAt ?? n.created_at) as string | number | undefined,
    }; })
    .filter((n) => n.title || n.type);
  const unread = notifications.filter((n) => !n.read).length;
  return {
    notifications,
    unreadCount: raw.unreadCount != null ? Math.max(0, num(raw.unreadCount, unread)) : unread,
    nextCursor: str(raw.nextCursor) ?? (raw.nextCursor != null ? String(raw.nextCursor) : null),
  };
}

export function normalizeNotifications(data: unknown): NotificationPayload[] {
  return normalizeNotificationsPage(data).notifications;
}

export interface TopUpPayload {
  id: string;
  status: string;
  amountUsd?: number;
  method?: string;
  createdAt?: string | number;
  isFirstChargeBonus?: boolean;
  bonusAmountUsd?: number;
  // Rial top-up (convert-at-deposit): rate locked at submission.
  currency?: string;
  amountRial?: number;
  amountToman?: number;
  lockedRateTomanPerUsd?: number;
  quotedAmountUsd?: number;
}

function normalizeTopUp(entry: unknown): TopUpPayload {
  const raw = asRecord(entry);
  return {
    id: String(raw.id ?? raw.requestId ?? raw.topupId ?? ""),
    status: String(raw.status ?? "pending"),
    amountUsd:
      raw.amountUsd != null || raw.quotedAmountUsd != null
        ? num(raw.amountUsd ?? raw.quotedAmountUsd)
        : undefined,
    method: str(raw.method),
    currency: str(raw.currency),
    amountRial: raw.amountRial != null ? num(raw.amountRial) : undefined,
    amountToman:
      raw.amountToman != null
        ? num(raw.amountToman)
        : raw.amountRial != null
          ? num(raw.amountRial) / 10
          : undefined,
    lockedRateTomanPerUsd:
      raw.lockedRateTomanPerUsd != null
        ? num(raw.lockedRateTomanPerUsd)
        : raw.lockedRate != null
          ? num(raw.lockedRate)
          : undefined,
    quotedAmountUsd: raw.quotedAmountUsd != null ? num(raw.quotedAmountUsd) : undefined,
    createdAt: (raw.createdAt ?? raw.created_at) as string | number | undefined,
    isFirstChargeBonus: Boolean(raw.isFirstChargeBonus),
    bonusAmountUsd: raw.bonusAmountUsd != null ? num(raw.bonusAmountUsd) : undefined,
  };
}

/** GET /api/wallet/topup -> list (wrapped or bare); GET /:id -> single. */
export function normalizeTopUps(data: unknown): TopUpPayload[] {
  const raw = asRecord(data);
  const list = Array.isArray(raw.topups)
    ? raw.topups
    : Array.isArray(raw.items)
      ? raw.items
      : Array.isArray(raw.requests)
        ? raw.requests
        : Array.isArray(data)
          ? data
          : raw.id != null || raw.requestId != null || raw.status
            ? [raw]
            : [];
  return list.map(normalizeTopUp);
}

export interface StarsQuote {
  id: string;
  invoiceUrl: string;
  quotedRate?: number;
  quotedAmountUsd?: number;
  expiresAt?: string | number;
}

/** POST /api/wallet/topup {method:"stars",amountStars} -> {invoiceUrl,quotedRate,quotedAmountUsd,expiresAt} */
export function normalizeStarsQuote(data: unknown): StarsQuote {
  const raw = asRecord(data);
  return {
    id: String(raw.id ?? raw.requestId ?? raw.topupId ?? ""),
    invoiceUrl: str(raw.invoiceUrl) ?? "",
    quotedRate: raw.quotedRate != null ? num(raw.quotedRate) : undefined,
    quotedAmountUsd: raw.quotedAmountUsd != null ? num(raw.quotedAmountUsd) : undefined,
    expiresAt:
      typeof raw.expiresAt === "string" || typeof raw.expiresAt === "number"
        ? raw.expiresAt
        : undefined,
  };
}

export interface StarsIndicativeQuote {
  amountStars: number;
  quotedAmountUsd?: number;
  starsToUsdRate?: number;
  indicative: boolean;
  expiresAt?: string | number;
}

/** POST /api/wallet/topup/stars/quote {amountStars} ->
 *  {amountStars,quotedAmountUsd,starsToUsdRate,indicative,expiresAt} (no invoice) */
export function normalizeStarsIndicativeQuote(data: unknown): StarsIndicativeQuote {
  const raw = asRecord(data);
  return {
    amountStars: num(raw.amountStars),
    quotedAmountUsd: raw.quotedAmountUsd != null ? num(raw.quotedAmountUsd) : undefined,
    starsToUsdRate:
      raw.starsToUsdRate != null
        ? num(raw.starsToUsdRate)
        : raw.quotedRate != null
          ? num(raw.quotedRate)
          : undefined,
    indicative: raw.indicative !== false,
    expiresAt:
      typeof raw.expiresAt === "string" || typeof raw.expiresAt === "number"
        ? raw.expiresAt
        : undefined,
  };
}

export function isQuoteExpired(
  quote: { expiresAt?: string | number } | null | undefined,
  now: number = Date.now(),
): boolean {
  if (!quote || quote.expiresAt == null) return false;
  const ms =
    typeof quote.expiresAt === "number"
      ? quote.expiresAt < 1e11
        ? quote.expiresAt * 1000
        : quote.expiresAt
      : Date.parse(quote.expiresAt);
  return Number.isFinite(ms) && ms <= now;
}

// ---- Payment config (public) ----

export const PAYMENT_INSTRUCTION_KEYS = [
  "bank_transfer",
  "crypto",
  "crypto_usdt",
  "crypto_bnb",
  "irr",
  "other",
] as const;
export type PaymentInstructionKey = (typeof PAYMENT_INSTRUCTION_KEYS)[number];

export interface PaymentConfig {
  paymentInstructions: Record<PaymentInstructionKey, string | null>;
  supportUrl: string | null;
  supportUsername: string | null;
  supportTelegramUrl: string | null;
  termsUrl: string | null;
}

/** GET /api/settings/payment-config (no auth) */
export function normalizePaymentConfig(data: unknown): PaymentConfig {
  const raw = asRecord(data);
  const inner = asRecord(raw.paymentConfig ?? raw.config ?? raw);
  const instructions = asRecord(inner.paymentInstructions);
  const pick = (v: unknown) => (typeof v === "string" && v.trim() ? v : null);
  const paymentInstructions = Object.fromEntries(
    PAYMENT_INSTRUCTION_KEYS.map((k) => [k, pick(instructions[k])]),
  ) as Record<PaymentInstructionKey, string | null>;
  return {
    paymentInstructions,
    supportUrl: pick(inner.supportUrl),
    supportUsername: pick(inner.supportUsername)?.replace(/^@/, "") ?? null,
    supportTelegramUrl: pick(inner.supportTelegramUrl),
    termsUrl: pick(inner.termsUrl),
  };
}

/** Plain-text instructions for a top-up method; null = honest empty state.
 *  Crypto falls back to the USDT/BNB-specific text when no generic crypto
 *  text is configured. Rendered as text only, never HTML. */
export function instructionForMethod(
  config: PaymentConfig | null | undefined,
  method: string,
): string | null {
  if (!config) return null;
  const i = config.paymentInstructions;
  if (method === "irr") return i.irr;
  if (method === "crypto") return i.crypto ?? i.crypto_usdt ?? i.crypto_bnb;
  if (method === "bank_transfer") return i.bank_transfer;
  if (method === "other") return i.other;
  return null;
}

/** Only https links are ever handed to window.open (t.me is https too). */
export function safeExternalUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

export function supportLink(config: PaymentConfig | null | undefined): string | null {
  if (!config) return null;
  const telegram = safeExternalUrl(config.supportTelegramUrl);
  if (telegram) return telegram;
  if (config.supportUsername && /^[A-Za-z0-9_]{5,64}$/.test(config.supportUsername)) {
    return `https://t.me/${config.supportUsername}`;
  }
  return safeExternalUrl(config.supportUrl);
}

// ---- Daily limits ----

export interface LimitsPayload {
  dailyDepositLimitUsd: number | null;
  dailyTicketSpendLimitUsd: number | null;
  depositUsedTodayUsd: number;
  ticketSpendUsedTodayUsd: number;
  depositRemainingTodayUsd: number | null;
  ticketSpendRemainingTodayUsd: number | null;
  resetsAt?: string | number;
  pendingDeposit?: PendingLimit | null;
  pendingSpend?: PendingLimit | null;
}

export interface PendingLimit {
  valueUsd: number | null;
  effectiveAt: string;
}

function pendingLimit(value: unknown): PendingLimit | null {
  const raw = asRecord(value);
  if (typeof raw.effectiveAt !== "string") return null;
  return { valueUsd: nullableNum(raw.valueUsd), effectiveAt: raw.effectiveAt };
}

function nullableNum(value: unknown): number | null {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** GET/PUT /api/me/limits -> {limits, usage:{...}} */
export function normalizeLimits(data: unknown): LimitsPayload {
  const raw = asRecord(data);
  const limits = asRecord(raw.limits ?? raw);
  const usage = asRecord(raw.usage);
  const depositLimit = nullableNum(limits.dailyDepositLimitUsd);
  const spendLimit = nullableNum(limits.dailyTicketSpendLimitUsd);
  const depositUsed = num(usage.depositUsedTodayUsd);
  const spendUsed = num(usage.ticketSpendUsedTodayUsd);
  return {
    dailyDepositLimitUsd: depositLimit,
    dailyTicketSpendLimitUsd: spendLimit,
    depositUsedTodayUsd: depositUsed,
    ticketSpendUsedTodayUsd: spendUsed,
    depositRemainingTodayUsd:
      usage.depositRemainingTodayUsd != null
        ? Math.max(0, num(usage.depositRemainingTodayUsd))
        : depositLimit != null
          ? Math.max(0, depositLimit - depositUsed)
          : null,
    ticketSpendRemainingTodayUsd:
      usage.ticketSpendRemainingTodayUsd != null
        ? Math.max(0, num(usage.ticketSpendRemainingTodayUsd))
        : spendLimit != null
          ? Math.max(0, spendLimit - spendUsed)
          : null,
    resetsAt:
      typeof usage.resetsAt === "string" || typeof usage.resetsAt === "number"
        ? usage.resetsAt
        : undefined,
    pendingDeposit: pendingLimit(asRecord(raw.pending).dailyDepositLimitUsd),
    pendingSpend: pendingLimit(asRecord(raw.pending).dailyTicketSpendLimitUsd),
  };
}

export function usagePct(used: number, limit: number | null): number {
  if (limit == null || limit <= 0) return 0;
  return Math.min(100, Math.max(0, (used / limit) * 100));
}

export interface LimitExceeded {
  kind: "deposit" | "ticket_spend";
  limitUsd?: number;
  usedTodayUsd?: number;
  remainingUsd?: number;
  resetsAt?: string | number;
}

/** 403 {error:"daily_deposit_limit_exceeded"|"daily_ticket_spend_limit_exceeded",
 *  limitUsd, usedTodayUsd, remainingUsd, resetsAt} */
export function parseLimitExceeded(status: number, body: unknown): LimitExceeded | null {
  if (status !== 403) return null;
  const raw = asRecord(body);
  const code = str(raw.error) ?? str(raw.code);
  if (code !== "daily_deposit_limit_exceeded" && code !== "daily_ticket_spend_limit_exceeded") {
    return null;
  }
  return {
    kind: code === "daily_deposit_limit_exceeded" ? "deposit" : "ticket_spend",
    limitUsd: raw.limitUsd != null ? num(raw.limitUsd) : undefined,
    usedTodayUsd: raw.usedTodayUsd != null ? num(raw.usedTodayUsd) : undefined,
    remainingUsd: raw.remainingUsd != null ? Math.max(0, num(raw.remainingUsd)) : undefined,
    resetsAt:
      typeof raw.resetsAt === "string" || typeof raw.resetsAt === "number" ? raw.resetsAt : undefined,
  };
}

/** POST /api/kyc 400 codes -> existing localized message keys. */
export function mapKycErrorCode(body: unknown): "under18" | "invalidDob" | null {
  const raw = asRecord(body);
  const code = str(raw.error) ?? str(raw.code);
  if (code === "under_18") return "under18";
  if (code === "invalid_date_of_birth") return "invalidDob";
  return null;
}

export interface MyTicketEntry {
  itemId: string;
  itemTitle: string;
  imageUrl?: string;
  status: string;
  endsAt?: number;
  ticketNumbers: number[];
  quantity: number;
  priceUsd?: number;
}

/** The server's per-user outcome wins over the item's status: a finished item is not a win. */
function ticketStatus(outcome: unknown, itemStatus: string): string {
  if (outcome === "won" || outcome === "lost" || outcome === "refunded") return outcome;
  return itemStatus;
}

/**
 * Proposed contract (needs Charlie): GET /api/me/tickets ->
 * { tickets: [{ itemId, itemTitle, imageUrl?, status, endsAt,
 *               ticketNumbers: number[], quantity, priceUsd? }] }
 * Tolerates grouped ({items:[...]}) and flat per-ticket rows
 * ({ticketNumber}) shapes so the screen works whichever lands.
 */
export function normalizeMyTickets(data: unknown): MyTicketEntry[] {
  const raw = asRecord(data);
  const list = Array.isArray(raw.tickets)
    ? raw.tickets
    : Array.isArray(raw.items)
      ? raw.items
      : Array.isArray(data)
        ? data
        : [];
  const byItem = new Map<string, MyTicketEntry>();
  for (const rawEntry of list) {
    const entry = asRecord(rawEntry);
    const nested = asRecord(entry.item);
    const itemId = String(entry.itemId ?? entry.item_id ?? nested.id ?? entry.id ?? "");
    if (!itemId) continue;
    const numbers: number[] = Array.isArray(entry.ticketNumbers)
      ? entry.ticketNumbers.map(Number).filter(Number.isFinite)
      : entry.ticketNumber != null
        ? [Number(entry.ticketNumber)].filter(Number.isFinite)
        : [];
    const existing = byItem.get(itemId);
    if (existing) {
      existing.ticketNumbers.push(...numbers);
      existing.quantity = Math.max(existing.quantity, existing.ticketNumbers.length);
      continue;
    }
    const endsAtRaw = entry.endsAt ?? nested.endsAt;
    byItem.set(itemId, {
      itemId,
      itemTitle: String(entry.itemTitle ?? entry.title ?? nested.title ?? ""),
      imageUrl: str(entry.imageUrl) ?? str(nested.imageUrl),
      status: ticketStatus(entry.outcome, String(entry.status ?? nested.status ?? "open")),
      endsAt: endsAtRaw != null ? num(endsAtRaw) || undefined : undefined,
      ticketNumbers: numbers,
      quantity: Math.max(num(entry.quantity, numbers.length), numbers.length),
      priceUsd: entry.priceUsd != null ? num(entry.priceUsd) : undefined,
    });
  }
  return [...byItem.values()].sort((a, b) => (a.endsAt ?? Infinity) - (b.endsAt ?? Infinity));
}
