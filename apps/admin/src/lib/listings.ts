// Listing types + economics helpers for the Admin Panel. All data comes from
// the real backend (see lib/itemsApi.ts); there is no mock data anymore
// (26 Dec 2026 audit: Overview showed hardcoded mock stats).

export type ListingStatus = "active" | "paused" | "ended";

export interface Listing {
  id: string;
  title: string;
  description: string;
  imageUrl: string | null;
  /** Falls back to the sponsor channel picture. */
  displayImageUrl?: string | null;
  deletable?: boolean;
  valueUsd: number;
  marginPct: number; // e.g. 15 for 15%
  ticketPriceUsd: number;
  ticketCount: number; // derived from margin by default, but overridable
  ticketsSold: number;
  status: ListingStatus;
  // Server-provided reroll threshold. NOTE (audit P0): the backend historically
  // stored this as a whole percent while the draw compared it to a ticket
  // count. The frontend displays both units (see rerollRequiredTickets) and
  // the backend must store/compare one canonical unit: required ticket count.
  rerollThreshold: number;
  endsAt: string; // ISO
  // Discovery fields (backend items.category/tags/is_featured/starts_at/
  // view_count) -- optional so older payloads/tests still typecheck.
  category?: string | null;
  tags?: string[];
  isFeatured?: boolean;
  startsAt?: string | null;
  viewCount?: number;
  createdAt?: string;
}

// reroll threshold percent = ceil(100 / (1 + margin)) — read-only, computed
// from margin, never directly editable.
export function rerollThresholdPct(marginPct: number): number {
  return Math.ceil(100 / (1 + marginPct / 100));
}

// ticket_count = ceil(item_value * (1 + margin) / ticket_price).
// Audit fix: this previously ignored ticket price (assumed $1 tickets), so a
// $5-ticket item got 5x too many tickets.
export function deriveTicketCount(
  valueUsd: number,
  marginPct: number,
  ticketPriceUsd: number,
): number {
  if (valueUsd <= 0 || ticketPriceUsd <= 0) return 0;
  return Math.ceil((valueUsd * (1 + marginPct / 100)) / ticketPriceUsd);
}

// Tickets that must sell for revenue to cover the item value at the ticket
// price — the economically meaningful reroll floor, in ticket-count units.
export function rerollRequiredTickets(valueUsd: number, ticketPriceUsd: number): number {
  if (valueUsd <= 0 || ticketPriceUsd <= 0) return 0;
  return Math.ceil(valueUsd / ticketPriceUsd);
}

export interface ListingValidationInput {
  title: string;
  description: string;
  imageUrl: string | null;
  valueUsd: number;
  marginPct: number;
  ticketPriceUsd: number;
  ticketCount: number;
  endsAtIso: string | null;
  ticketsSold: number;
  isEditMode: boolean;
  economicsFrozen: boolean;
}

// Client-side bounds mirroring sane server limits (audit P2: unbounded admin
// inputs overflowed Postgres numeric columns and returned 500s). The backend
// must enforce the same bounds; this only fails fast with a readable message.
export function validateListingInput(input: ListingValidationInput): string | null {
  if (!input.title.trim()) return "Title is required.";
  if (input.title.trim().length > 120) return "Title must be 120 characters or fewer.";
  if (input.description.length > 2000) return "Description must be 2000 characters or fewer.";
  if (input.imageUrl) {
    if (input.imageUrl.length > 2048) return "Image URL is too long.";
    let url: URL;
    try {
      url = new URL(input.imageUrl);
    } catch {
      return "Image URL must be a valid URL.";
    }
    if (url.protocol !== "https:") return "Image URL must use https://.";
  }
  if (!Number.isFinite(input.valueUsd) || input.valueUsd <= 0 || input.valueUsd > 1_000_000) {
    return "Item value must be between $0 and $1,000,000.";
  }
  if (!Number.isFinite(input.marginPct) || input.marginPct < 0 || input.marginPct > 200) {
    return "Margin must be between 0% and 200%.";
  }
  if (
    !Number.isFinite(input.ticketPriceUsd) ||
    input.ticketPriceUsd < 0.01 ||
    input.ticketPriceUsd > 10_000
  ) {
    return "Ticket price must be between $0.01 and $10,000.";
  }
  if (
    !Number.isInteger(input.ticketCount) ||
    input.ticketCount < 1 ||
    input.ticketCount > 1_000_000
  ) {
    return "Ticket count must be a whole number between 1 and 1,000,000.";
  }
  if (input.ticketCount < input.ticketsSold) {
    return "Ticket count can't be below the number already sold.";
  }
  if (!input.endsAtIso) return "A valid end date/time is required.";
  if (!input.isEditMode && new Date(input.endsAtIso).getTime() <= Date.now()) {
    return "End date/time must be in the future.";
  }
  return null;
}

export type ListingFilter = "all" | ListingStatus | "featured";
export type ListingSort = "ending" | "sold" | "value" | "newest";

/** Search (title/category/tags) + status/featured filter for the Listings tab. */
export function filterListings(
  listings: Listing[],
  search: string,
  filter: ListingFilter,
): Listing[] {
  const q = search.trim().toLowerCase();
  return listings.filter((l) => {
    if (filter === "featured" ? !l.isFeatured : filter !== "all" && l.status !== filter) {
      return false;
    }
    if (!q) return true;
    return [l.title, l.category ?? "", ...(l.tags ?? [])]
      .join(" ")
      .toLowerCase()
      .includes(q);
  });
}

export function sortListings(listings: Listing[], sort: ListingSort): Listing[] {
  const by = {
    ending: (a: Listing, b: Listing) => a.endsAt.localeCompare(b.endsAt),
    sold: (a: Listing, b: Listing) => b.ticketsSold - a.ticketsSold,
    value: (a: Listing, b: Listing) => b.valueUsd - a.valueUsd,
    newest: (a: Listing, b: Listing) =>
      (b.createdAt ?? "").localeCompare(a.createdAt ?? ""),
  }[sort];
  // Featured first (matches backend feed order), then the chosen sort.
  return [...listings].sort(
    (a, b) => Number(Boolean(b.isFeatured)) - Number(Boolean(a.isFeatured)) || by(a, b),
  );
}

/** Slug check mirroring backend normalizeSlug (a-z, 0-9, -, _; max 64). */
export function isValidSlug(value: string): boolean {
  return /^[a-z0-9][a-z0-9_-]{0,63}$/.test(value.trim().toLowerCase());
}

export function parseTagsInput(value: string): string[] {
  return value
    .split(",")
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean)
    .slice(0, 10);
}
