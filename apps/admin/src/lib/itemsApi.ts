// Real backend client for /admin/items, the Listings/Overview/ListingForm screens' data source.
import { apiErrorMessage, apiFetch } from "@/lib/api";
import { rerollThresholdPct, type Listing, type ListingStatus } from "@/lib/listings";

// Raw shape returned by adminItems.ts's toItemResponse -- already camelCase, but `status` is the
// DB's 5-state lifecycle string plus a separate isPaused flag, not yet collapsed into the admin
// UI's 3-state ListingStatus (see toListingStatus below).
interface RawItem {
  id: string;
  title: string;
  description: string;
  imageUrl: string | null;
  displayImageUrl?: string | null;
  deletable?: boolean;
  valueUsd: number;
  marginPct: number;
  ticketPriceUsd: number;
  ticketCount: number;
  ticketsSold: number;
  rerollThreshold: number;
  status: "open" | "drawing" | "sold_out" | "completed" | "rerolled" | "refunded";
  isPaused: boolean;
  category?: string | null;
  tags?: string[];
  isFeatured?: boolean;
  startsAt?: string | null;
  viewCount?: number;
  endsAt: string;
  createdAt: string;
}

export interface ListingInput {
  title: string;
  description: string;
  imageUrl: string | null;
  valueUsd: number;
  marginPct: number;
  ticketPriceUsd: number;
  ticketCountOverride: number | null; // null = let the server derive it from value/margin
  endsAt: string; // ISO
  category?: string | null;
  tags?: string[];
  isFeatured?: boolean;
  startsAt?: string | null;
}

function extractMessage(body: unknown, fallback: string): string {
  return apiErrorMessage(body, fallback);
}

// Collapses the DB's 5 non-"active" lifecycle states into the admin UI's single "ended" bucket
// (matches ListingRow.tsx/Listings.tsx's existing 3-way active/paused/ended model, which
// predates the real backend and was left as-is here rather than redesigned to show 5 distinct
// terminal states -- see checkpoint notes, this was a pragmatic call to avoid scope creep into
// the status-badge/filter UI, not a technical constraint).
function toListingStatus(status: RawItem["status"], isPaused: boolean): ListingStatus {
  if (status !== "open") return "ended";
  return isPaused ? "paused" : "active";
}

function toListing(raw: RawItem): Listing {
  return {
    id: raw.id,
    title: raw.title,
    description: raw.description,
    imageUrl: raw.imageUrl,
    displayImageUrl: raw.displayImageUrl,
    deletable: raw.deletable,
    valueUsd: raw.valueUsd,
    marginPct: raw.marginPct,
    ticketPriceUsd: raw.ticketPriceUsd,
    ticketCount: raw.ticketCount,
    ticketsSold: raw.ticketsSold,
    status: toListingStatus(raw.status, raw.isPaused),
    rerollThreshold: raw.rerollThreshold,
    category: raw.category ?? null,
    tags: raw.tags ?? [],
    isFeatured: Boolean(raw.isFeatured),
    startsAt: raw.startsAt ?? null,
    viewCount: raw.viewCount ?? 0,
    endsAt: raw.endsAt,
    createdAt: raw.createdAt,
  };
}

function toWriteBody(input: ListingInput) {
  return {
    title: input.title,
    description: input.description,
    imageUrl: input.imageUrl,
    valueUsd: input.valueUsd,
    marginPct: input.marginPct,
    ticketPriceUsd: input.ticketPriceUsd,
    ticketCountOverride: input.ticketCountOverride,
    endsAt: input.endsAt,
    // Only send discovery fields when the form set them, so an edit that
    // doesn't touch them can't clear category/tags/featured server-side.
    ...(input.category !== undefined ? { category: input.category } : {}),
    ...(input.tags !== undefined ? { tags: input.tags } : {}),
    ...(input.isFeatured !== undefined ? { isFeatured: input.isFeatured } : {}),
    ...(input.startsAt !== undefined ? { startsAt: input.startsAt } : {}),
  };
}

export async function fetchListings(token: string): Promise<Listing[]> {
  // Follow nextCursor so listings past the first page are not dropped.
  const all: RawItem[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 10; page++) {
    const url: string = `/api/admin/items${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`;
    const res: Response = await apiFetch(url, { token, cacheTtlMs: 15_000 });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error(extractMessage(data, "Couldn't load listings."));
    all.push(...(data.items as RawItem[]));
    cursor = data.nextCursor ?? null;
    if (!cursor) break;
  }
  return all.map(toListing);
}

export async function createListing(
  token: string,
  input: ListingInput,
  idempotencyKey?: string,
): Promise<Listing> {
  const res = await apiFetch("/api/admin/items", {
    method: "POST",
    token,
    body: toWriteBody(input),
    headers: idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {},
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(extractMessage(data, "Couldn't create listing."));
  return toListing(data.item as RawItem);
}

export async function updateListing(token: string, id: string, input: ListingInput): Promise<Listing> {
  const res = await apiFetch(`/api/admin/items/${id}`, { method: "PUT", token, body: toWriteBody(input) });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(extractMessage(data, "Couldn't save listing."));
  return toListing(data.item as RawItem);
}

/** Listing returned by an action, or null when the backend only acks —
 *  caller refetches the list in that case. */
function actionListing(data: unknown): Listing | null {
  const item = (data as { item?: RawItem } | null)?.item;
  return item ? toListing(item) : null;
}

/** POST /api/admin/items/:id/pause (admin v2 contract; was PATCH toggle). */
export async function pauseListing(token: string, id: string): Promise<Listing | null> {
  const res = await apiFetch(`/api/admin/items/${id}/pause`, { method: "POST", token, body: {} });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(extractMessage(data, "Couldn't pause listing."));
  return actionListing(data);
}

/** POST /api/admin/items/:id/resume. */
export async function resumeListing(token: string, id: string): Promise<Listing | null> {
  const res = await apiFetch(`/api/admin/items/${id}/resume`, { method: "POST", token, body: {} });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(extractMessage(data, "Couldn't resume listing."));
  return actionListing(data);
}

export interface EndListingResult {
  listing: Listing | null;
  /** Backend outcome wording when provided (drawn / refunded / message). */
  outcome?: string;
}

/** POST /api/admin/items/:id/end — draw if threshold met, else refunds. */
export async function endListing(token: string, id: string): Promise<EndListingResult> {
  const res = await apiFetch(`/api/admin/items/${id}/end`, { method: "POST", token, body: {} });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(extractMessage(data, "Couldn't end listing."));
  const record = (data ?? {}) as Record<string, unknown>;
  const outcome =
    typeof record.outcome === "string"
      ? record.outcome
      : typeof record.status === "string"
        ? record.status
        : typeof record.message === "string"
          ? record.message
          : undefined;
  return { listing: actionListing(data), outcome };
}

export async function deleteListing(token: string, id: string): Promise<void> {
  const res = await apiFetch(`/api/admin/items/${id}`, { method: "DELETE", token });
  if (res.status === 204) return;
  const data = await res.json().catch(() => null);
  throw new Error(extractMessage(data, "Couldn't delete listing."));
}

// Re-exported so ListingForm.tsx can compute the read-only reroll threshold preview without a
// second import path for the same formula.
export { rerollThresholdPct };

/** PATCH /api/admin/items/:id/featured { isFeatured } — pin/unpin in feed. */
export async function setListingFeatured(
  token: string,
  id: string,
  isFeatured: boolean,
): Promise<Listing> {
  const res = await apiFetch(`/api/admin/items/${id}/featured`, {
    method: "PATCH",
    token,
    body: { isFeatured },
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(extractMessage(data, "Couldn't update featured state."));
  return toListing(data.item as RawItem);
}

/** POST /api/admin/items/:id/clone — fresh copy, new draw seed, 0 sold. */
export async function cloneListing(token: string, id: string, idempotencyKey: string): Promise<Listing> {
  const res = await apiFetch(`/api/admin/items/${id}/clone`, {
    method: "POST",
    token,
    body: {},
    headers: { "Idempotency-Key": idempotencyKey },
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(extractMessage(data, "Couldn't clone listing."));
  return toListing(data.item as RawItem);
}
