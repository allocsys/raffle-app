// Real backend client for apps/backend/src/api/routes/adminItems.ts, replacing MOCK_LISTINGS
// (apps/admin/src/lib/mockData.ts) as the Listings/Overview/ListingForm screens' data source --
// same pattern as apps/admin/src/screens/Settings.tsx's direct apiFetch("/admin/settings") calls.
import { apiFetch } from "@/lib/api";
import { rerollThresholdPct, type Listing, type ListingStatus } from "@/lib/mockData";

// Raw shape returned by adminItems.ts's toItemResponse -- already camelCase, but `status` is the
// DB's 5-state lifecycle string plus a separate isPaused flag, not yet collapsed into the admin
// UI's 3-state ListingStatus (see toListingStatus below).
interface RawItem {
  id: string;
  title: string;
  description: string;
  imageUrl: string | null;
  valueUsd: number;
  marginPct: number;
  ticketPriceUsd: number;
  ticketCount: number;
  ticketsSold: number;
  rerollThreshold: number;
  status: "open" | "drawing" | "sold_out" | "completed" | "rerolled" | "refunded";
  isPaused: boolean;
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
}

function extractMessage(body: unknown, fallback: string): string {
  if (body && typeof body === "object" && typeof (body as Record<string, unknown>).message === "string") {
    return (body as { message: string }).message;
  }
  return fallback;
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
    valueUsd: raw.valueUsd,
    marginPct: raw.marginPct,
    ticketPriceUsd: raw.ticketPriceUsd,
    ticketCount: raw.ticketCount,
    ticketsSold: raw.ticketsSold,
    status: toListingStatus(raw.status, raw.isPaused),
    rerollThreshold: raw.rerollThreshold,
    endsAt: raw.endsAt,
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
  };
}

export async function fetchListings(token: string): Promise<Listing[]> {
  const res = await apiFetch("/admin/items", { token });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(extractMessage(data, "Couldn't load listings."));
  return (data.items as RawItem[]).map(toListing);
}

export async function createListing(token: string, input: ListingInput): Promise<Listing> {
  const res = await apiFetch("/admin/items", { method: "POST", token, body: toWriteBody(input) });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(extractMessage(data, "Couldn't create listing."));
  return toListing(data.item as RawItem);
}

export async function updateListing(token: string, id: string, input: ListingInput): Promise<Listing> {
  const res = await apiFetch(`/admin/items/${id}`, { method: "PUT", token, body: toWriteBody(input) });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(extractMessage(data, "Couldn't save listing."));
  return toListing(data.item as RawItem);
}

export async function togglePauseListing(token: string, id: string): Promise<Listing> {
  const res = await apiFetch(`/admin/items/${id}/pause`, { method: "PATCH", token });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(extractMessage(data, "Couldn't pause/resume listing."));
  return toListing(data.item as RawItem);
}

export async function deleteListing(token: string, id: string): Promise<void> {
  const res = await apiFetch(`/admin/items/${id}`, { method: "DELETE", token });
  if (res.status === 204) return;
  const data = await res.json().catch(() => null);
  throw new Error(extractMessage(data, "Couldn't delete listing."));
}

// Re-exported so ListingForm.tsx can compute the read-only reroll threshold preview without a
// second import path for the same formula.
export { rerollThresholdPct };
