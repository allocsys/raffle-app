import { Hono } from "hono";
import type { Env } from "@/lib/env";
import { createDbClient } from "@/lib/db/client";
import type { ItemRow } from "@/lib/db/types";
import { requireAdminAuth } from "@/api/middleware/adminAuth";

export const adminItemsRoute = new Hono<{ Bindings: Env }>();

// Unit note: margin_pct is stored as a fraction in Postgres (numeric(5,4), e.g. 0.15 -- same
// convention as platform_settings.default_margin_pct, see adminSettings.ts's identical constant)
// but the admin panel's UI/mock data (apps/admin/src/lib/mockData.ts's Listing.marginPct) use a
// whole percent (e.g. 15). Converting at this route boundary keeps that DB-internal fraction from
// leaking into the frontend contract.
const FRACTION_TO_PERCENT = 100;

// reroll_threshold (migrations/0001_init.sql) is stored as a whole-percent integer, matching
// apps/admin/src/lib/mockData.ts's rerollThresholdPct() -- NOT a ticket count. Recomputed here
// server-side (never trusted from the client) since it must stay derived from margin at
// creation time, never directly editable (plan.md Trust & Fairness payout-safety guarantee).
function rerollThresholdPct(marginPct: number): number {
  return Math.ceil(100 / (1 + marginPct / 100));
}

// ticket_count default, mirrors apps/admin/src/lib/mockData.ts's deriveTicketCount() exactly.
// Overridable per item (existing ListingForm.tsx ticket-count-override field), but the default
// itself is always server-computed from value/margin, never trusted from the client either.
function deriveTicketCount(valueUsd: number, marginPct: number): number {
  return Math.ceil(valueUsd * (1 + marginPct / 100));
}

function toItemResponse(row: ItemRow) {
  // Mirrors apps/admin/src/lib/mockData.ts's Listing shape (the admin frontend contract), plus
  // the fields mockData's mock-only Listing type never needed (description/imageUrl/endsAt) --
  // see checkpoint notes: ListingForm.tsx needs these to create a real item.
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    imageUrl: row.image_url,
    valueUsd: Number(row.value_usd),
    marginPct: Number(row.margin_pct) * FRACTION_TO_PERCENT,
    ticketPriceUsd: Number(row.ticket_price_usd),
    ticketCount: row.ticket_count,
    ticketsSold: row.tickets_sold, // read-only -- derived from actual sales, never admin-settable
    rerollThreshold: row.reroll_threshold,
    status: row.status,
    isPaused: row.is_paused,
    endsAt: row.ends_at.toISOString(),
    createdAt: row.created_at.toISOString(),
  };
}

interface ItemWriteBody {
  title?: unknown;
  description?: unknown;
  imageUrl?: unknown;
  valueUsd?: unknown;
  marginPct?: unknown;
  ticketPriceUsd?: unknown;
  ticketCountOverride?: unknown; // omit/null to use the server-derived default
  endsAt?: unknown;
}

interface ValidatedItemFields {
  title: string;
  description: string;
  imageUrl: string | null;
  valueUsd: number;
  marginPct: number;
  ticketPriceUsd: number;
  ticketCount: number;
  rerollThreshold: number;
  endsAt: Date;
}

class ValidationError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

// Shared by POST (create) and PUT (edit) -- same field set, same rules, same derivation. Throws
// ValidationError with the same {error, message} shape adminSettings.ts's PUT route uses, so
// callers can catch-and-respond consistently.
function validateItemFields(body: ItemWriteBody | null): ValidatedItemFields {
  // Bind each field to a local before narrowing, rather than re-testing `body?.field` inline in
  // multiple places -- keeps every check a simple single-variable narrow instead of leaning on
  // TS's optional-chaining narrowing holding across separate expressions/branches.
  const rawTitle = body?.title;
  const rawDescription = body?.description;
  const rawImageUrl = body?.imageUrl;
  const rawTicketCountOverride = body?.ticketCountOverride;
  const rawEndsAt = body?.endsAt;

  const title = typeof rawTitle === "string" ? rawTitle.trim() : "";
  if (!title) throw new ValidationError("invalid_title", "Title is required.");

  const description = typeof rawDescription === "string" ? rawDescription : "";

  const trimmedImageUrl = typeof rawImageUrl === "string" ? rawImageUrl.trim() : "";
  const imageUrl = trimmedImageUrl ? trimmedImageUrl : null;

  const valueUsd = Number(body?.valueUsd);
  if (!Number.isFinite(valueUsd) || valueUsd <= 0) {
    throw new ValidationError("invalid_value", "Item value must be greater than $0.");
  }

  const marginPct = Number(body?.marginPct);
  if (!Number.isFinite(marginPct) || marginPct < 0) {
    throw new ValidationError("invalid_margin", "Margin can't be negative.");
  }

  const ticketPriceUsd = Number(body?.ticketPriceUsd);
  if (!Number.isFinite(ticketPriceUsd) || ticketPriceUsd <= 0) {
    throw new ValidationError("invalid_ticket_price", "Ticket price must be greater than $0.");
  }

  // Mirrors ListingForm.tsx's isOverridden logic: an explicit override wins, otherwise derive
  // from value/margin. Always recomputed server-side -- never trust a client-sent ticketCount
  // that doesn't also come with an explicit "this is intentionally overridden" signal.
  const derivedTicketCount = deriveTicketCount(valueUsd, marginPct);
  let ticketCount = derivedTicketCount;
  if (rawTicketCountOverride !== undefined && rawTicketCountOverride !== null) {
    const override = Number(rawTicketCountOverride);
    if (!Number.isInteger(override) || override <= 0) {
      throw new ValidationError("invalid_ticket_count", "Ticket count must be a positive whole number.");
    }
    ticketCount = override;
  }

  const endsAtRaw = typeof rawEndsAt === "string" ? new Date(rawEndsAt) : null;
  if (!endsAtRaw || Number.isNaN(endsAtRaw.getTime())) {
    throw new ValidationError("invalid_ends_at", "A valid end date/time is required.");
  }

  return {
    title,
    description,
    imageUrl,
    valueUsd,
    marginPct,
    ticketPriceUsd,
    ticketCount,
    rerollThreshold: rerollThresholdPct(marginPct),
    endsAt: endsAtRaw,
  };
}

// List ALL items regardless of status -- unlike the consumer feed (items.ts's GET /api/items,
// which filters to status='open' and is_paused=false), the admin table needs to show everything
// so paused/ended/sold-out listings are still visible and manageable.
adminItemsRoute.get("/", requireAdminAuth(), async (c) => {
  const sql = createDbClient(c.env);
  // NOTE: Hyperdrive caches read-only SELECT queries by default and does not invalidate on
  // writes -- without the comment below, an admin editing/pausing an item and immediately
  // refreshing this list could see stale pre-write data. Referencing now() in a comment forces
  // Hyperdrive to treat the query as uncacheable (see adminSettings.ts's loadSettingsWithUpdaterName
  // for the fuller explanation and the PR #11 fix this pattern comes from). Do not remove.
  const items = await sql<ItemRow[]>`
    select * from items order by created_at desc
    -- cache-bust: now()
  `;
  return c.json({ items: items.map(toItemResponse) });
});

adminItemsRoute.get("/:id", requireAdminAuth(), async (c) => {
  const sql = createDbClient(c.env);
  const [item] = await sql<ItemRow[]>`
    select * from items where id = ${c.req.param("id")}
    -- cache-bust: now()
  `;
  if (!item) return c.json({ error: "not_found" }, 404);
  return c.json({ item: toItemResponse(item) });
});

adminItemsRoute.post("/", requireAdminAuth(), async (c) => {
  const body = await c.req.json<ItemWriteBody>().catch(() => null);

  let fields: ValidatedItemFields;
  try {
    fields = validateItemFields(body);
  } catch (err) {
    if (err instanceof ValidationError) return c.json({ error: err.code, message: err.message }, 400);
    throw err;
  }

  const sql = createDbClient(c.env);
  const [item] = await sql<ItemRow[]>`
    insert into items (
      title, description, image_url, value_usd, ticket_price_usd, margin_pct,
      ticket_count, reroll_threshold, ends_at
    ) values (
      ${fields.title}, ${fields.description}, ${fields.imageUrl}, ${fields.valueUsd},
      ${fields.ticketPriceUsd}, ${fields.marginPct / FRACTION_TO_PERCENT},
      ${fields.ticketCount}, ${fields.rerollThreshold}, ${fields.endsAt}
    )
    returning *
  `;
  // insert...returning* only fails to return a row if the insert itself failed, which would
  // already have thrown -- but TS can't know that from array destructuring alone.
  if (!item) return c.json({ error: "item_not_created" }, 500);
  return c.json({ item: toItemResponse(item) }, 201);
});

adminItemsRoute.put("/:id", requireAdminAuth(), async (c) => {
  const id = c.req.param("id");
  const body = await c.req.json<ItemWriteBody>().catch(() => null);

  let fields: ValidatedItemFields;
  try {
    fields = validateItemFields(body);
  } catch (err) {
    if (err instanceof ValidationError) return c.json({ error: err.code, message: err.message }, 400);
    throw err;
  }

  const sql = createDbClient(c.env);

  // tickets_sold is read-only/derived (never admin-settable, see toItemResponse's comment) --
  // guard against shrinking ticket_count below what's already sold here with a clear error,
  // rather than letting it fall through to the DB's tickets_sold_within_total check constraint
  // and surface as an opaque 500.
  const [existing] = await sql<ItemRow[]>`select * from items where id = ${id}`;
  if (!existing) return c.json({ error: "not_found" }, 404);
  if (fields.ticketCount < existing.tickets_sold) {
    return c.json(
      {
        error: "ticket_count_below_sold",
        message: `Ticket count can't be less than the ${existing.tickets_sold} tickets already sold.`,
      },
      400,
    );
  }

  const [item] = await sql<ItemRow[]>`
    update items
    set title = ${fields.title},
        description = ${fields.description},
        image_url = ${fields.imageUrl},
        value_usd = ${fields.valueUsd},
        ticket_price_usd = ${fields.ticketPriceUsd},
        margin_pct = ${fields.marginPct / FRACTION_TO_PERCENT},
        ticket_count = ${fields.ticketCount},
        reroll_threshold = ${fields.rerollThreshold},
        ends_at = ${fields.endsAt}
    where id = ${id}
    returning *
  `;
  // existing was confirmed present above, but a concurrent delete between that check and this
  // update is a real (if rare) race, not just a type-system technicality -- fail loudly rather
  // than pass an undefined row into toItemResponse.
  if (!item) return c.json({ error: "item_not_found" }, 404);
  return c.json({ item: toItemResponse(item) });
});

// Pause/resume toggle (apps/admin/src/components/ListingRow.tsx's pause/resume icon button --
// previously just flipped local mock state). Only meaningful while status='open' (see
// migrations/0005_items_is_paused.sql's header comment) -- rejecting outside that state instead
// of silently no-op'ing so the admin UI can surface a clear reason rather than a toggle that
// appears to do nothing.
adminItemsRoute.patch("/:id/pause", requireAdminAuth(), async (c) => {
  const id = c.req.param("id");
  const sql = createDbClient(c.env);

  const [existing] = await sql<ItemRow[]>`select * from items where id = ${id}`;
  if (!existing) return c.json({ error: "not_found" }, 404);
  if (existing.status !== "open") {
    return c.json(
      {
        error: "cannot_pause_non_open_item",
        message: "Only listings that are currently open can be paused or resumed.",
      },
      409,
    );
  }

  const [item] = await sql<ItemRow[]>`
    update items set is_paused = not is_paused where id = ${id}
    returning *
  `;
  // Same race as PUT above: existing was confirmed present, but a concurrent delete between
  // that check and this update is possible -- guard rather than assume.
  if (!item) return c.json({ error: "item_not_found" }, 404);
  return c.json({ item: toItemResponse(item) });
});

// Hard delete, but ONLY when nothing has sold yet (tickets_sold = 0) -- otherwise dependent
// wallet_transactions/tickets/draws rows would be orphaned (agreed decision, see checkpoint:
// do NOT force-delete regardless of tickets sold). An admin wanting to stop a listing that has
// already sold tickets should end/cancel it via the existing completed/refunded statuses
// instead -- this route doesn't do that state transition itself, it only refuses to delete.
adminItemsRoute.delete("/:id", requireAdminAuth(), async (c) => {
  const id = c.req.param("id");
  const sql = createDbClient(c.env);

  const [existing] = await sql<ItemRow[]>`select * from items where id = ${id}`;
  if (!existing) return c.json({ error: "not_found" }, 404);
  if (existing.tickets_sold > 0) {
    return c.json(
      {
        error: "cannot_delete_item_with_sales",
        message:
          "This listing already has tickets sold and can't be deleted. End or cancel it instead.",
      },
      409,
    );
  }

  await sql`delete from items where id = ${id}`;
  return c.body(null, 204);
});
