import { Hono } from "hono";
import type { Env } from "@/lib/env";
import { createDbClient } from "@/lib/db/client";
import type { ItemRow } from "@/lib/db/types";
import { requireAdminAuth } from "@/api/middleware/adminAuth";
import { deriveTicketCount, requiredTicketCount, roundUsd } from "@/lib/economics";
import { generateDrawSeed, sha256Hex } from "@/lib/draw/fairness";
import { isHttpsUrl, isUuid, parseJsonBody } from "@/lib/http";
import { writeAdminAudit } from "@/lib/audit";

export const adminItemsRoute = new Hono<{ Bindings: Env }>();

const FRACTION_TO_PERCENT = 100; // margin stored as fraction, API uses whole percent

function toItemResponse(row: ItemRow) {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    imageUrl: row.image_url,
    valueUsd: Number(row.value_usd),
    marginPct: Number(row.margin_pct) * FRACTION_TO_PERCENT,
    ticketPriceUsd: Number(row.ticket_price_usd),
    ticketCount: row.ticket_count,
    ticketsSold: row.tickets_sold,
    // Canonical unit: required TICKET COUNT (migration 0009), not a percent.
    rerollThreshold: row.reroll_threshold,
    drawSeedHash: row.draw_seed_hash,
    status: row.status,
    isPaused: row.is_paused,
    endsAt: new Date(row.ends_at).toISOString(),
    createdAt: new Date(row.created_at).toISOString(),
  };
}

interface ItemWriteBody {
  title?: unknown;
  description?: unknown;
  imageUrl?: unknown;
  valueUsd?: unknown;
  marginPct?: unknown;
  ticketPriceUsd?: unknown;
  ticketCountOverride?: unknown;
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

function validateItemFields(body: ItemWriteBody | null, opts: { requireFutureEndsAt: boolean }): ValidatedItemFields {
  const title = typeof body?.title === "string" ? body.title.trim() : "";
  if (!title || title.length > 200) {
    throw new ValidationError("invalid_title", "Title is required (max 200 chars).");
  }
  const description = typeof body?.description === "string" ? body.description : "";
  if (description.length > 5000) {
    throw new ValidationError("invalid_description", "Description is too long (max 5000 chars).");
  }
  const trimmedImageUrl = typeof body?.imageUrl === "string" ? body.imageUrl.trim() : "";
  if (trimmedImageUrl && !isHttpsUrl(trimmedImageUrl)) {
    throw new ValidationError("invalid_image_url", "Image URL must be a valid https URL.");
  }
  const imageUrl = trimmedImageUrl ? trimmedImageUrl : null;

  const valueUsd = Number(body?.valueUsd);
  if (!Number.isFinite(valueUsd) || valueUsd <= 0 || valueUsd > 1_000_000) {
    throw new ValidationError("invalid_value", "Item value must be between $0 and $1,000,000.");
  }
  const marginPct = Number(body?.marginPct);
  if (!Number.isFinite(marginPct) || marginPct < 0 || marginPct > 200) {
    throw new ValidationError("invalid_margin", "Margin must be between 0% and 200%.");
  }
  const ticketPriceUsd = Number(body?.ticketPriceUsd);
  if (!Number.isFinite(ticketPriceUsd) || ticketPriceUsd < 0.01 || ticketPriceUsd > 10_000) {
    throw new ValidationError("invalid_ticket_price", "Ticket price must be between $0.01 and $10,000.");
  }

  // Canonical economics (audit P0-1): counts divide by ticket price; threshold is the
  // required ticket count to cover the payout. Server-derived, never client-trusted.
  const rerollThreshold = requiredTicketCount(valueUsd, ticketPriceUsd);
  let ticketCount = deriveTicketCount(valueUsd, marginPct, ticketPriceUsd);
  const override = body?.ticketCountOverride;
  if (override !== undefined && override !== null) {
    const parsed = Number(override);
    if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 1_000_000) {
      throw new ValidationError("invalid_ticket_count", "Ticket count must be a positive whole number (max 1,000,000).");
    }
    ticketCount = parsed;
  }
  if (ticketCount < rerollThreshold) {
    throw new ValidationError(
      "ticket_count_below_reroll_threshold",
      `Ticket count (${ticketCount}) can't cover the payout; at least ${rerollThreshold} tickets are required.`,
    );
  }

  const endsAt = typeof body?.endsAt === "string" ? new Date(body.endsAt) : null;
  if (!endsAt || Number.isNaN(endsAt.getTime())) {
    throw new ValidationError("invalid_ends_at", "A valid end date/time is required.");
  }
  if (endsAt.getTime() > Date.now() + 2 * 365 * 24 * 60 * 60 * 1000) {
    throw new ValidationError("invalid_ends_at", "End date is too far in the future (max 2 years).");
  }
  if (opts.requireFutureEndsAt && endsAt.getTime() <= Date.now()) {
    throw new ValidationError("invalid_ends_at", "End date must be in the future.");
  }

  return {
    title,
    description,
    imageUrl,
    valueUsd: roundUsd(valueUsd),
    marginPct,
    ticketPriceUsd: roundUsd(ticketPriceUsd),
    ticketCount,
    rerollThreshold,
    endsAt,
  };
}

adminItemsRoute.get("/", requireAdminAuth(), async (c) => {
  const sql = createDbClient(c.env);
  const items = await sql<ItemRow[]>`
    select * from items order by created_at desc
    -- cache-bust: now()
  `;
  return c.json({ items: items.map(toItemResponse) });
});

adminItemsRoute.get("/:id", requireAdminAuth(), async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "invalid_id" }, 400);
  const sql = createDbClient(c.env);
  const [item] = await sql<ItemRow[]>`
    select * from items where id = ${id}
    -- cache-bust: now()
  `;
  if (!item) return c.json({ error: "not_found" }, 404);
  return c.json({ item: toItemResponse(item) });
});

adminItemsRoute.post("/", requireAdminAuth(), async (c) => {
  const body = await parseJsonBody<ItemWriteBody & Record<string, unknown>>(c.req);
  if (!body) return c.json({ error: "invalid_json" }, 400);
  let fields: ValidatedItemFields;
  try {
    fields = validateItemFields(body, { requireFutureEndsAt: true });
  } catch (err) {
    if (err instanceof ValidationError) return c.json({ error: err.code, message: err.message }, 400);
    throw err;
  }

  // Commit-reveal: generate the draw seed now, publish only its hash.
  const seed = generateDrawSeed();
  const seedHash = await sha256Hex(seed);
  const sql = createDbClient(c.env);
  const item = await sql.begin(async (tx) => {
    const [created] = await tx<ItemRow[]>`
      insert into items (
        title, description, image_url, value_usd, ticket_price_usd, margin_pct,
        ticket_count, reroll_threshold, ends_at, draw_seed_hash, draw_seed_secret
      ) values (
        ${fields.title}, ${fields.description}, ${fields.imageUrl}, ${fields.valueUsd},
        ${fields.ticketPriceUsd}, ${fields.marginPct / FRACTION_TO_PERCENT},
        ${fields.ticketCount}, ${fields.rerollThreshold}, ${fields.endsAt}, ${seedHash}, ${seed}
      )
      returning *
    `;
    if (created) {
      await writeAdminAudit(tx, {
        adminId: c.var.admin.sub,
        action: "item.create",
        entityType: "item",
        entityId: created.id,
        metadata: { title: fields.title, valueUsd: fields.valueUsd, ticketCount: fields.ticketCount, rerollThreshold: fields.rerollThreshold },
      });
    }
    return created ?? null;
  });
  if (!item) return c.json({ error: "item_not_created" }, 500);
  return c.json({ item: toItemResponse(item) }, 201);
});

// PUT: economics (value/price/margin/ticket count) freeze after the first sale, and on
// non-open items entirely; ends_at may only be extended after sales. Title/description/
// image stay editable. Every edit is audit-logged (audit P1).
adminItemsRoute.put("/:id", requireAdminAuth(), async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "invalid_id" }, 400);
  const body = await parseJsonBody<ItemWriteBody & Record<string, unknown>>(c.req);
  if (!body) return c.json({ error: "invalid_json" }, 400);
  let fields: ValidatedItemFields;
  try {
    fields = validateItemFields(body, { requireFutureEndsAt: false });
  } catch (err) {
    if (err instanceof ValidationError) return c.json({ error: err.code, message: err.message }, 400);
    throw err;
  }

  const sql = createDbClient(c.env);
  const result = await sql.begin(async (tx) => {
    const [existing] = await tx<ItemRow[]>`select * from items where id = ${id} for update`;
    if (!existing) return { error: "not_found" as const, status: 404 as const };

    const economicsChanged =
      roundUsd(Number(existing.value_usd)) !== fields.valueUsd ||
      roundUsd(Number(existing.ticket_price_usd)) !== fields.ticketPriceUsd ||
      Math.abs(Number(existing.margin_pct) * FRACTION_TO_PERCENT - fields.marginPct) > 1e-9 ||
      existing.ticket_count !== fields.ticketCount;
    if (economicsChanged && (existing.tickets_sold > 0 || existing.status !== "open")) {
      return {
        error: "economics_frozen" as const,
        status: 409 as const,
        message: "Value, ticket price, margin and ticket count are frozen after the first sale.",
      };
    }
    if (fields.ticketCount < existing.tickets_sold) {
      return {
        error: "ticket_count_below_sold" as const,
        status: 400 as const,
        message: `Ticket count can't be less than the ${existing.tickets_sold} tickets already sold.`,
      };
    }
    if (
      existing.tickets_sold > 0 &&
      fields.endsAt.getTime() < new Date(existing.ends_at).getTime()
    ) {
      return {
        error: "ends_at_cannot_shorten" as const,
        status: 409 as const,
        message: "End time can only be extended after tickets have sold.",
      };
    }

    const [item] = await tx<ItemRow[]>`
      update items
      set title = ${fields.title}, description = ${fields.description}, image_url = ${fields.imageUrl},
          value_usd = ${fields.valueUsd}, ticket_price_usd = ${fields.ticketPriceUsd},
          margin_pct = ${fields.marginPct / FRACTION_TO_PERCENT},
          ticket_count = ${fields.ticketCount}, reroll_threshold = ${fields.rerollThreshold},
          ends_at = ${fields.endsAt}
      where id = ${id}
      returning *
    `;
    if (!item) return { error: "not_found" as const, status: 404 as const };
    await writeAdminAudit(tx, {
      adminId: c.var.admin.sub,
      action: "item.update",
      entityType: "item",
      entityId: id,
      metadata: { economicsChanged, ticketsSold: existing.tickets_sold },
    });
    return { item };
  });

  if ("error" in result) {
    return c.json({ error: result.error, message: result.message }, result.status);
  }
  return c.json({ item: toItemResponse(result.item) });
});

adminItemsRoute.patch("/:id/pause", requireAdminAuth(), async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "invalid_id" }, 400);
  const sql = createDbClient(c.env);
  const result = await sql.begin(async (tx) => {
    const [existing] = await tx<ItemRow[]>`select * from items where id = ${id} for update`;
    if (!existing) return { error: "not_found" as const, status: 404 as const };
    if (existing.status !== "open") {
      return { error: "cannot_pause_non_open_item" as const, status: 409 as const };
    }
    const [item] = await tx<ItemRow[]>`
      update items set is_paused = not is_paused where id = ${id} returning *
    `;
    if (!item) return { error: "not_found" as const, status: 404 as const };
    await writeAdminAudit(tx, {
      adminId: c.var.admin.sub,
      action: item.is_paused ? "item.pause" : "item.resume",
      entityType: "item",
      entityId: id,
    });
    return { item };
  });
  if ("error" in result) return c.json({ error: result.error }, result.status);
  return c.json({ item: toItemResponse(result.item) });
});

adminItemsRoute.delete("/:id", requireAdminAuth(), async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "invalid_id" }, 400);
  const sql = createDbClient(c.env);
  const result = await sql.begin(async (tx) => {
    const [existing] = await tx<ItemRow[]>`select * from items where id = ${id} for update`;
    if (!existing) return { error: "not_found" as const, status: 404 as const };
    if (existing.tickets_sold > 0) {
      return { error: "cannot_delete_item_with_sales" as const, status: 409 as const };
    }
    await tx`delete from watchlist_items where item_id = ${id}`;
    await tx`delete from items where id = ${id}`;
    await writeAdminAudit(tx, {
      adminId: c.var.admin.sub,
      action: "item.delete",
      entityType: "item",
      entityId: id,
      metadata: { title: existing.title },
    });
    return { ok: true as const };
  });
  if ("error" in result) return c.json({ error: result.error }, result.status);
  return c.body(null, 204);
});
