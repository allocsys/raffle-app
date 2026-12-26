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
    referredUsers: users.map((u: any, i: number) => ({
      id: String(u?.id ?? i),
      username: typeof u?.username === "string" ? u.username : null,
      firstName:
        typeof u?.firstName === "string"
          ? u.firstName
          : typeof u?.first_name === "string"
            ? u.first_name
            : null,
      hasActivity: Boolean(u?.hasActivity ?? u?.has_activity),
    })),
  };
}

export interface WinnerPayload {
  id: string;
  name: string;
  itemWon: string;
}

/** GET /api/winners (auth-required) -> { winners: [...] } */
export function normalizeWinners(data: unknown): WinnerPayload[] {
  const raw = asRecord(data);
  const list = Array.isArray(raw.winners) ? raw.winners : Array.isArray(data) ? data : [];
  return list.map((w: any, i: number) => ({
    id: String(w?.drawId ?? w?.id ?? i),
    name: String(w?.winnerName ?? w?.name ?? w?.winnerFirstName ?? ""),
    itemWon: String(w?.itemTitle ?? w?.itemWon ?? w?.title ?? ""),
  }));
}

export interface NotificationPayload {
  id: string;
  title: string;
  body?: string;
  createdAt?: string | number;
  read?: boolean;
}

/** GET /api/wallet/notifications -> { notifications: [...] } (bare array tolerated) */
export function normalizeNotifications(data: unknown): NotificationPayload[] {
  const raw = asRecord(data);
  const list = Array.isArray(raw.notifications)
    ? raw.notifications
    : Array.isArray(raw.items)
      ? raw.items
      : Array.isArray(data)
        ? data
        : [];
  return list
    .map((n: any, i: number) => ({
      id: String(n?.id ?? i),
      title: String(n?.title ?? n?.message ?? n?.type ?? ""),
      body: str(n?.body) ?? (n?.title ? str(n?.message) : undefined),
      createdAt: n?.createdAt ?? n?.created_at,
      read: typeof n?.read === "boolean" ? n.read : undefined,
    }))
    .filter((n) => n.title);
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

function normalizeTopUp(raw: any): TopUpPayload {
  return {
    id: String(raw?.id ?? raw?.requestId ?? raw?.topupId ?? ""),
    status: String(raw?.status ?? "pending"),
    amountUsd:
      raw?.amountUsd != null || raw?.quotedAmountUsd != null
        ? num(raw.amountUsd ?? raw.quotedAmountUsd)
        : undefined,
    method: str(raw?.method),
    currency: str(raw?.currency),
    amountRial: raw?.amountRial != null ? num(raw.amountRial) : undefined,
    amountToman:
      raw?.amountToman != null
        ? num(raw.amountToman)
        : raw?.amountRial != null
          ? num(raw.amountRial) / 10
          : undefined,
    lockedRateTomanPerUsd:
      raw?.lockedRateTomanPerUsd != null
        ? num(raw.lockedRateTomanPerUsd)
        : raw?.lockedRate != null
          ? num(raw.lockedRate)
          : undefined,
    quotedAmountUsd: raw?.quotedAmountUsd != null ? num(raw.quotedAmountUsd) : undefined,
    createdAt: raw?.createdAt ?? raw?.created_at,
    isFirstChargeBonus: Boolean(raw?.isFirstChargeBonus),
    bonusAmountUsd: raw?.bonusAmountUsd != null ? num(raw.bonusAmountUsd) : undefined,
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
  for (const entry of list as any[]) {
    const itemId = String(entry?.itemId ?? entry?.item_id ?? entry?.item?.id ?? entry?.id ?? "");
    if (!itemId) continue;
    const numbers: number[] = Array.isArray(entry?.ticketNumbers)
      ? entry.ticketNumbers.map(Number).filter(Number.isFinite)
      : entry?.ticketNumber != null
        ? [Number(entry.ticketNumber)].filter(Number.isFinite)
        : [];
    const existing = byItem.get(itemId);
    if (existing) {
      existing.ticketNumbers.push(...numbers);
      existing.quantity = Math.max(existing.quantity, existing.ticketNumbers.length);
      continue;
    }
    const endsAtRaw = entry?.endsAt ?? entry?.item?.endsAt;
    byItem.set(itemId, {
      itemId,
      itemTitle: String(entry?.itemTitle ?? entry?.title ?? entry?.item?.title ?? ""),
      imageUrl: str(entry?.imageUrl) ?? str(entry?.item?.imageUrl),
      status: String(entry?.status ?? entry?.item?.status ?? "open"),
      endsAt: endsAtRaw != null ? num(endsAtRaw) || undefined : undefined,
      ticketNumbers: numbers,
      quantity: Math.max(num(entry?.quantity, numbers.length), numbers.length),
      priceUsd: entry?.priceUsd != null ? num(entry.priceUsd) : undefined,
    });
  }
  return [...byItem.values()].sort((a, b) => (a.endsAt ?? Infinity) - (b.endsAt ?? Infinity));
}
