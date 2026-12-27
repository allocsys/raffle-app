import { Hono } from "hono";
import type { Env } from "@/lib/env";
import { createDbClient } from "@/lib/db/client";
import type { ItemRow } from "@/lib/db/types";
import { requireAdminAuth } from "@/api/middleware/adminAuth";
import { deriveTicketCount, requiredTicketCount, roundUsd } from "@/lib/economics";
import { generateDrawSeed, sha256Hex } from "@/lib/draw/fairness";
import { isHttpsUrl, isUuid, parseJsonBody } from "@/lib/http";
import { writeAdminAudit } from "@/lib/audit";
import { normalizeSlug, normalizeTags } from "@/lib/discovery";
import { decideEnd, decidePause, decideResume } from "@/lib/adminControl";
import { dispatchOutboxSoon, enqueueOutbox } from "@/lib/outbox";
import { invalidateCategoriesCache } from "@/lib/displayCache";

export const adminItemsRoute = new Hono<{ Bindings: Env }>();

// Item 14: any successful admin item write (create/update incl. category/
// tags, pause/resume/end, featured, clone, delete) invalidates the cached
// categories/tags facets immediately; TTL is only the backstop.
adminItemsRoute.use("*", async (c, next) => {
  await next();
  if (c.req.method !== "GET" && c.res.status < 400) invalidateCategoriesCache();
});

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
    category: row.category,
    tags: row.tags ?? [],
    isFeatured: row.is_featured ?? false,
    featuredAt: row.featured_at ? new Date(row.featured_at).toISOString() : null,
    startsAt: row.starts_at ? new Date(row.starts_at).toISOString() : null,
    viewCount: Number(row.view_count ?? 0),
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
  category?: unknown;
  tags?: unknown;
  isFeatured?: unknown;
  startsAt?: unknown;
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
  category: string | null;
  tags: string[];
  isFeatured: boolean;
  startsAt: Date | null;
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

  let category: string | null = null;
  if (body?.category !== undefined && body.category !== null && body.category !== "") {
    category = normalizeSlug(body.category);
    if (!category) {
      throw new ValidationError("invalid_category", "Category must be a slug (a-z, 0-9, -, _; max 64).");
    }
  }
  const tags = normalizeTags(body?.tags);
  if (tags === null) {
    throw new ValidationError("invalid_tags", "Tags must be an array of up to 10 slugs.");
  }
  if (body?.isFeatured !== undefined && typeof body.isFeatured !== "boolean") {
    throw new ValidationError("invalid_is_featured", "isFeatured must be a boolean.");
  }
  const isFeatured = body?.isFeatured === true;
  let startsAt: Date | null = null;
  if (body?.startsAt !== undefined && body.startsAt !== null && body.startsAt !== "") {
    startsAt = typeof body.startsAt === "string" ? new Date(body.startsAt) : null;
    if (!startsAt || Number.isNaN(startsAt.getTime())) {
      throw new ValidationError("invalid_starts_at", "startsAt must be a valid date/time.");
    }
    if (startsAt.getTime() >= endsAt.getTime()) {
      throw new ValidationError("invalid_starts_at", "startsAt must be before endsAt.");
    }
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
    category,
    tags,
    isFeatured,
    startsAt,
  };
}

// GET /admin/items?q=&status=&category=&featured=true&limit= (default 200, max 500)
adminItemsRoute.get("/", requireAdminAuth(), async (c) => {
  const status = c.req.query("status");
  if (status && !["open","drawing","sold_out","completed","rerolled","refunded"].includes(status)) {
    return c.json({ error: "invalid_status" }, 400);
  }
  const rawCategory = c.req.query("category");
  const category = rawCategory ? normalizeSlug(rawCategory) : null;
  if (rawCategory && !category) return c.json({ error: "invalid_category" }, 400);
  const q = c.req.query("q")?.trim() ?? "";
  if (q.length > 100) return c.json({ error: "invalid_query" }, 400);
  const parsedLimit = parseInt(c.req.query("limit") ?? "", 10);
  const limit = Number.isNaN(parsedLimit) || parsedLimit <= 0 ? 200 : Math.min(parsedLimit, 500);
  const sql = createDbClient(c.env);
  const pattern = q ? `%${q.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%` : null;
  const items = await sql<ItemRow[]>`
    select * from items
    where true
      ${status ? sql`and status = ${status}` : sql``}
      ${category ? sql`and category = ${category}` : sql``}
      ${c.req.query("featured") === "true" ? sql`and is_featured = true` : sql``}
      ${pattern ? sql`and (title ilike ${pattern} escape '\\' or description ilike ${pattern} escape '\\')` : sql``}
    order by is_featured desc, created_at desc
    limit ${limit}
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
        ticket_count, reroll_threshold, ends_at, draw_seed_hash, draw_seed_secret,
        category, tags, is_featured, featured_at, starts_at
      ) values (
        ${fields.title}, ${fields.description}, ${fields.imageUrl}, ${fields.valueUsd},
        ${fields.ticketPriceUsd}, ${fields.marginPct / FRACTION_TO_PERCENT},
        ${fields.ticketCount}, ${fields.rerollThreshold}, ${fields.endsAt}, ${seedHash}, ${seed},
        ${fields.category}, ${tx.array(fields.tags)}, ${fields.isFeatured},
        ${fields.isFeatured ? new Date() : null}, ${fields.startsAt}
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
      fields.startsAt !== null &&
      fields.startsAt.getTime() > Date.now()
    ) {
      return {
        error: "starts_at_frozen" as const,
        status: 409 as const,
        message: "An item with sales cannot be moved back to a future start.",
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

    // Discovery fields are preserve-on-omit so older admin clients that don't send
    // them can't accidentally clear category/tags/featured/starts_at on edit.
    const category = body.category === undefined ? existing.category : fields.category;
    const tags = body.tags === undefined ? (existing.tags ?? []) : fields.tags;
    const isFeatured = body.isFeatured === undefined ? existing.is_featured : fields.isFeatured;
    const startsAt =
      body.startsAt === undefined
        ? existing.starts_at
          ? new Date(existing.starts_at)
          : null
        : fields.startsAt;
    const [item] = await tx<ItemRow[]>`
      update items
      set title = ${fields.title}, description = ${fields.description}, image_url = ${fields.imageUrl},
          value_usd = ${fields.valueUsd}, ticket_price_usd = ${fields.ticketPriceUsd},
          margin_pct = ${fields.marginPct / FRACTION_TO_PERCENT},
          ticket_count = ${fields.ticketCount}, reroll_threshold = ${fields.rerollThreshold},
          ends_at = ${fields.endsAt}, category = ${category}, tags = ${tx.array(tags)},
          is_featured = ${isFeatured},
          featured_at = case when ${isFeatured} and not is_featured then now()
                             when not ${isFeatured} then null else featured_at end,
          starts_at = ${startsAt}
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

// PATCH /admin/items/:id/featured { isFeatured: boolean } — pin/unpin in the feed.
adminItemsRoute.patch("/:id/featured", requireAdminAuth(), async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "invalid_id" }, 400);
  const body = await parseJsonBody<{ isFeatured?: unknown }>(c.req);
  if (!body || typeof body.isFeatured !== "boolean") {
    return c.json({ error: "invalid_is_featured" }, 400);
  }
  const isFeatured = body.isFeatured;
  const sql = createDbClient(c.env);
  const result = await sql.begin(async (tx) => {
    const [existing] = await tx<ItemRow[]>`select * from items where id = ${id} for update`;
    if (!existing) return { error: "not_found" as const, status: 404 as const };
    const [item] = await tx<ItemRow[]>`
      update items
      set is_featured = ${isFeatured},
          featured_at = case when ${isFeatured} then coalesce(featured_at, now()) else null end
      where id = ${id}
      returning *
    `;
    if (!item) return { error: "not_found" as const, status: 404 as const };
    await writeAdminAudit(tx, {
      adminId: c.var.admin.sub,
      action: isFeatured ? "item.feature" : "item.unfeature",
      entityType: "item",
      entityId: id,
    });
    return { item };
  });
  if ("error" in result) return c.json({ error: result.error }, result.status);
  return c.json({ item: toItemResponse(result.item) });
});

/**
 * POST /admin/items/:id/clone { title?, endsAt?, startsAt?, isFeatured? }
 * Copies economics/category/tags/image/description into a fresh open item with
 * tickets_sold=0, view_count=0 and a NEW commit-reveal seed. endsAt defaults to
 * now + the source item's original duration (min 1h); startsAt defaults to null
 * (live immediately) unless provided. Source item is untouched.
 */
adminItemsRoute.post("/:id/clone", requireAdminAuth(), async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "invalid_id" }, 400);
  const body = (await parseJsonBody<Record<string, unknown>>(c.req)) ?? {};
  const sql = createDbClient(c.env);
  const [source] = await sql<ItemRow[]>`select * from items where id = ${id}`;
  if (!source) return c.json({ error: "not_found" }, 404);

  const title =
    typeof body.title === "string" && body.title.trim()
      ? body.title.trim()
      : `${source.title} (copy)`;
  if (title.length > 200) return c.json({ error: "invalid_title" }, 400);
  const originalDurationMs =
    new Date(source.ends_at).getTime() - new Date(source.created_at).getTime();
  let endsAt: Date;
  if (body.endsAt !== undefined && body.endsAt !== null) {
    endsAt = typeof body.endsAt === "string" ? new Date(body.endsAt) : new Date(NaN);
    if (Number.isNaN(endsAt.getTime()) || endsAt.getTime() <= Date.now()) {
      return c.json({ error: "invalid_ends_at" }, 400);
    }
  } else {
    endsAt = new Date(Date.now() + Math.max(originalDurationMs, 60 * 60 * 1000));
  }
  let startsAt: Date | null = null;
  if (body.startsAt !== undefined && body.startsAt !== null) {
    startsAt = typeof body.startsAt === "string" ? new Date(body.startsAt) : new Date(NaN);
    if (Number.isNaN(startsAt.getTime()) || startsAt.getTime() >= endsAt.getTime()) {
      return c.json({ error: "invalid_starts_at" }, 400);
    }
  }
  if (body.isFeatured !== undefined && typeof body.isFeatured !== "boolean") {
    return c.json({ error: "invalid_is_featured" }, 400);
  }
  const isFeatured = body.isFeatured === true;

  const seed = generateDrawSeed();
  const seedHash = await sha256Hex(seed);
  const item = await sql.begin(async (tx) => {
    const [created] = await tx<ItemRow[]>`
      insert into items (
        title, description, image_url, value_usd, ticket_price_usd, margin_pct,
        ticket_count, reroll_threshold, ends_at, draw_seed_hash, draw_seed_secret,
        category, tags, is_featured, featured_at, starts_at
      ) values (
        ${title}, ${source.description}, ${source.image_url}, ${source.value_usd},
        ${source.ticket_price_usd}, ${source.margin_pct},
        ${source.ticket_count}, ${source.reroll_threshold}, ${endsAt}, ${seedHash}, ${seed},
        ${source.category}, ${tx.array(source.tags ?? [])}, ${isFeatured},
        ${isFeatured ? new Date() : null}, ${startsAt}
      )
      returning *
    `;
    if (created) {
      await writeAdminAudit(tx, {
        adminId: c.var.admin.sub,
        action: "item.clone",
        entityType: "item",
        entityId: created.id,
        metadata: { clonedFrom: id, title },
      });
    }
    return created ?? null;
  });
  if (!item) return c.json({ error: "item_not_created" }, 500);
  return c.json({ item: toItemResponse(item) }, 201);
});

/**
 * POST /api/admin/items/:id/pause and /resume — explicit, idempotent versions
 * of the legacy PATCH toggle: pausing a paused item (or resuming a live /
 * terminal one) returns the current item unchanged. Pausing a non-open item
 * is 409 cannot_pause_non_open_item; resuming a drawing/sold_out item is
 * 409 cannot_resume_non_open_item. Audit-logged. -> { item }
 */
function pauseResumeHandler(action: "pause" | "resume") {
  return async (c: {
    req: { param: (k: string) => string };
    env: Env;
    var: { admin: { sub: string } };
    json: (body: unknown, status?: number) => Response;
  }) => {
    const id = c.req.param("id");
    if (!isUuid(id)) return c.json({ error: "invalid_id" }, 400);
    const sql = createDbClient(c.env);
    const result = await sql.begin(async (tx) => {
      const [existing] = await tx<ItemRow[]>`select * from items where id = ${id} for update`;
      if (!existing) return { error: "not_found" as const, status: 404 as const };
      const decision = action === "pause" ? decidePause(existing) : decideResume(existing);
      if (decision.action === "conflict") {
        return { error: decision.error, status: 409 as const };
      }
      let item = existing;
      if (decision.action !== "noop") {
        const [updated] = await tx<ItemRow[]>`
          update items set is_paused = ${action === "pause"} where id = ${id} returning *
        `;
        if (!updated) return { error: "not_found" as const, status: 404 as const };
        item = updated;
      }
      await writeAdminAudit(tx, {
        adminId: c.var.admin.sub,
        action: action === "pause" ? "item.pause" : "item.resume",
        entityType: "item",
        entityId: id,
        metadata: { changed: decision.action !== "noop", status: existing.status },
      });
      return { item };
    });
    if ("error" in result) return c.json({ error: result.error }, result.status);
    return c.json({ item: toItemResponse(result.item) });
  };
}
adminItemsRoute.post("/:id/pause", requireAdminAuth(), pauseResumeHandler("pause"));
adminItemsRoute.post("/:id/resume", requireAdminAuth(), pauseResumeHandler("resume"));

/**
 * POST /api/admin/items/:id/end — end an open item now through the existing
 * deadline path: claim to 'drawing' (ends_at pulled to now, pause cleared)
 * and enqueue execute_draw via the transactional outbox. The consumer draws
 * when tickets_sold >= reroll_threshold, otherwise refunds every buyer in
 * full — no direct ledger writes here. Idempotent: drawing/sold_out items
 * return current state (draw already owned by outbox/reconciler) and
 * terminal items return their final state. Audit-logged. -> { item }
 * The returned item is re-read after a best-effort outbox dispatch, so it may
 * already be completed/rerolled/refunded; if dispatch fails it stays
 * 'drawing' and the reconciler finishes it.
 */
adminItemsRoute.post("/:id/end", requireAdminAuth(), async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "invalid_id" }, 400);
  const sql = createDbClient(c.env);
  const result = await sql.begin(async (tx) => {
    const [existing] = await tx<ItemRow[]>`select * from items where id = ${id} for update`;
    if (!existing) return { error: "not_found" as const, status: 404 as const };
    const decision = decideEnd(existing);
    let item = existing;
    if (decision.action === "end") {
      const [updated] = await tx<ItemRow[]>`
        update items
        set status = 'drawing', is_paused = false, ends_at = least(ends_at, now())
        where id = ${id} and status = 'open'
        returning *
      `;
      if (!updated) return { error: "not_found" as const, status: 404 as const };
      item = updated;
      await enqueueOutbox(tx, { type: "execute_draw", itemId: id });
    }
    await writeAdminAudit(tx, {
      adminId: c.var.admin.sub,
      action: "item.end",
      entityType: "item",
      entityId: id,
      metadata: {
        decision: decision.action,
        status: existing.status,
        ticketsSold: existing.tickets_sold,
        rerollThreshold: existing.reroll_threshold,
        expectedOutcome:
          decision.action === "end"
            ? existing.tickets_sold >= existing.reroll_threshold && existing.tickets_sold > 0
              ? "draw"
              : "refund"
            : null,
      },
    });
    return { item, ended: decision.action === "end" };
  });
  if ("error" in result) return c.json({ error: result.error }, result.status);
  if (result.ended) {
    dispatchOutboxSoon(sql, c.env);
    const [fresh] = await sql<ItemRow[]>`select * from items where id = ${id} -- cache-bust: now()`;
    if (fresh) return c.json({ item: toItemResponse(fresh) });
  }
  return c.json({ item: toItemResponse(result.item) });
});
