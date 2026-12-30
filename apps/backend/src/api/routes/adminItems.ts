import { loadTicketPrice } from "@/lib/ticketPrice";
import { notificationText } from "@/lib/i18n";
import { deleteBlockReason } from "@/lib/itemDeletion";
import { displayImageUrl } from "@/lib/channelMedia";
import { Hono } from "hono";
import type { Env } from "@/lib/env";
import type { AppEnv, Principal } from "@/lib/appEnv";
import { db } from "@/lib/db/client";
import type { ItemRow } from "@/lib/db/types";
import { itemColumns } from "@/lib/db/columns";
import { requireAdminAuth } from "@/api/middleware/adminAuth";
import { deriveTicketCount, requiredTicketCount, roundUsd } from "@/lib/economics";
import { generateDrawSeed, sha256Hex } from "@/lib/draw/fairness";
import { isHttpsUrl, isUuid, isValidIdempotencyKey } from "@/lib/http";
import { EMPTY_BODY_SCHEMA, parseSchemaBody, type Schema } from "@/lib/schema";
import { cursorTimestamp, isCursorTimestamp, pageResult, parsePageParams } from "@/lib/pagination";
import { auditActor, writeAdminAudit } from "@/lib/audit";
import { normalizeSlug, normalizeTags } from "@/lib/discovery";
import { decideEnd, decidePause, decideResume } from "@/lib/adminControl";
import { dispatchOutboxSoon, enqueueNotification, enqueueOutbox } from "@/lib/outbox";
import { invalidateCategoriesCache } from "@/lib/displayCache";

export const adminItemsRoute = new Hono<AppEnv>();

// Item 14: any successful admin item write (create/update incl. category/
// tags, pause/resume/end, featured, clone, delete) invalidates the cached
// categories/tags facets immediately; TTL is only the backstop.
adminItemsRoute.use("*", async (c, next) => {
  await next();
  if (c.req.method !== "GET" && c.res.status < 400) invalidateCategoriesCache();
});

function purgeEnabled(env: AppEnv["Bindings"]): boolean {
  return env.ADMIN_PURGE_LISTINGS === "on";
}

const FRACTION_TO_PERCENT = 100; // margin stored as fraction, API uses whole percent

function toItemResponse(row: ItemRow & { sponsor_channel?: string | null }, purge: boolean) {
  return {
    id: row.id,
    deletable: deleteBlockReason(row, purge) === null,
    title: row.title,
    description: row.description,
    imageUrl: row.image_url,
    // What to show; imageUrl stays raw so edits round-trip.
    displayImageUrl: displayImageUrl(row.image_url, row.sponsor_channel),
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
    sponsorId: row.sponsor_id ?? null,
    campaignId: row.campaign_id ?? null,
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

// Item 16 wire schema for item create/update (Beta ListingInput shape,
// incl. null imageUrl/ticketCountOverride/category/startsAt).
export const ITEM_WRITE_SCHEMA: Schema = {
  title: { type: "string", error: "invalid_title" },
  description: { type: "string", nullable: true, error: "invalid_description" },
  imageUrl: { type: "string", nullable: true, error: "invalid_image_url" },
  valueUsd: { type: "number", error: "invalid_value" },
  marginPct: { type: "number", error: "invalid_margin" },
  // Accepted for older clients and ignored: the ticket price is fixed.
  ticketPriceUsd: { type: "number", error: "invalid_ticket_price" },
  ticketCountOverride: { type: "integer", nullable: true, error: "invalid_ticket_count" },
  endsAt: { type: "string", error: "invalid_ends_at" },
  category: { type: "string", nullable: true, error: "invalid_category" },
  tags: { type: "array", nullable: true, error: "invalid_tags" },
  isFeatured: { type: "boolean", error: "invalid_is_featured" },
  startsAt: { type: "string", nullable: true, error: "invalid_starts_at" },
};

function validateItemFields(
  body: ItemWriteBody | null,
  opts: { requireFutureEndsAt: boolean; ticketPriceUsd: number },
): ValidatedItemFields {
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

  const valueUsd = typeof body?.valueUsd === "number" ? body.valueUsd : NaN;
  if (!Number.isFinite(valueUsd) || valueUsd <= 0 || valueUsd > 1_000_000) {
    throw new ValidationError("invalid_value", "Item value must be between $0 and $1,000,000.");
  }
  const marginPct = typeof body?.marginPct === "number" ? body.marginPct : NaN;
  if (!Number.isFinite(marginPct) || marginPct < 0 || marginPct > 200) {
    throw new ValidationError("invalid_margin", "Margin must be between 0% and 200%.");
  }
  const ticketPriceUsd = opts.ticketPriceUsd;

  // Canonical economics (audit P0-1): counts divide by ticket price; threshold is the
  // required ticket count to cover the payout. Server-derived, never client-trusted.
  const rerollThreshold = requiredTicketCount(valueUsd, ticketPriceUsd);
  let ticketCount = deriveTicketCount(valueUsd, marginPct, ticketPriceUsd);
  const override = body?.ticketCountOverride;
  if (override !== undefined && override !== null) {
    const parsed = typeof override === "number" ? override : NaN;
    if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 1_000_000) {
      throw new ValidationError(
        "invalid_ticket_count",
        "Ticket count must be a positive whole number (max 1,000,000).",
      );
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
    throw new ValidationError(
      "invalid_ends_at",
      "End date is too far in the future (max 2 years).",
    );
  }
  if (opts.requireFutureEndsAt && endsAt.getTime() <= Date.now()) {
    throw new ValidationError("invalid_ends_at", "End date must be in the future.");
  }

  let category: string | null = null;
  if (body?.category !== undefined && body.category !== null && body.category !== "") {
    category = normalizeSlug(body.category);
    if (!category) {
      throw new ValidationError(
        "invalid_category",
        "Category must be a slug (a-z, 0-9, -, _; max 64).",
      );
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

// GET /admin/items?q=&status=&category=&featured=true&limit=&cursor=
// (default limit 200, max 500; invalid limit/featured/status are 400s, no
// silent fallback/clamp). Featured first, then newest, id tiebreaker;
// keyset cursor [featuredRank, createdAtMicroseconds, id] (item 23).
// -> { items, nextCursor } (nextCursor additive).
adminItemsRoute.get("/", requireAdminAuth(), async (c) => {
  const status = c.req.query("status");
  if (
    status &&
    !["open", "drawing", "sold_out", "completed", "rerolled", "refunded"].includes(status)
  ) {
    return c.json({ error: "invalid_status" }, 400);
  }
  const rawCategory = c.req.query("category");
  const category = rawCategory ? normalizeSlug(rawCategory) : null;
  if (rawCategory && !category) return c.json({ error: "invalid_category" }, 400);
  const q = c.req.query("q")?.trim() ?? "";
  if (q.length > 100) return c.json({ error: "invalid_query" }, 400);
  const rawFeatured = c.req.query("featured");
  if (rawFeatured !== undefined && !["true", "false", "1", "0"].includes(rawFeatured)) {
    return c.json({ error: "invalid_featured" }, 400);
  }
  const featuredOnly = rawFeatured === "true" || rawFeatured === "1";
  const page = parsePageParams((k) => c.req.query(k), 200, 500);
  if (!page) return c.json({ error: "invalid_pagination" }, 400);
  const k = page.cursor;
  if (
    k &&
    !(
      k.length === 3 &&
      (k[0] === 0 || k[0] === 1) &&
      isCursorTimestamp(k[1]) &&
      isUuid(k[2] as string)
    )
  ) {
    return c.json({ error: "invalid_cursor" }, 400);
  }
  const sql = db(c);
  const pattern = q ? `%${q.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%` : null;
  const items = await sql<(ItemRow & { cursor_ts: string })[]>`
    select ${itemColumns(sql)},
           (select s.channel_username from sponsors s where s.id = items.sponsor_id) as sponsor_channel,
           to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_ts
    from items
    where true
      ${status ? sql`and status = ${status}` : sql``}
      ${category ? sql`and category = ${category}` : sql``}
      ${featuredOnly ? sql`and is_featured = true` : sql``}
      ${pattern ? sql`and (title ilike ${pattern} escape '\\' or description ilike ${pattern} escape '\\')` : sql``}
      ${
        k
          ? sql`and ((case when is_featured then 0 else 1 end) > ${k[0] as number}
          or ((case when is_featured then 0 else 1 end) = ${k[0] as number}
              and (created_at, id) < (${k[1] as string}::timestamptz, ${k[2] as string}::uuid)))`
          : sql``
      }
    order by is_featured desc, created_at desc, id desc
    limit ${page.limit + 1}
  `;
  const { page: pageRows, nextCursor } = pageResult(items, page.limit, (r) => [
    r.is_featured ? 0 : 1,
    cursorTimestamp(r, r.created_at),
    r.id,
  ]);
  return c.json({ items: pageRows.map((r) => toItemResponse(r, purgeEnabled(c.env))), nextCursor });
});

adminItemsRoute.get("/:id", requireAdminAuth(), async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "invalid_id" }, 400);
  const sql = db(c);
  const [item] = await sql<(ItemRow & { sponsor_channel: string | null })[]>`
    select ${itemColumns(sql)},
           (select s.channel_username from sponsors s where s.id = items.sponsor_id) as sponsor_channel
    from items where id = ${id}
  `;
  if (!item) return c.json({ error: "not_found" }, 404);
  return c.json({ item: toItemResponse(item, purgeEnabled(c.env)) });
});

adminItemsRoute.post("/", requireAdminAuth(), async (c) => {
  const parsedBody = await parseSchemaBody(c.req, ITEM_WRITE_SCHEMA);
  if (!parsedBody.ok) return c.json({ error: parsedBody.error, field: parsedBody.field }, 400);
  const body = parsedBody.body as ItemWriteBody & Record<string, unknown>;
  const sql = db(c);
  const price = await loadTicketPrice(sql);
  let fields: ValidatedItemFields;
  try {
    fields = validateItemFields(body, { requireFutureEndsAt: true, ticketPriceUsd: price.usd });
  } catch (err) {
    if (err instanceof ValidationError)
      return c.json({ error: err.code, message: err.message }, 400);
    throw err;
  }

  const key = c.req.header("Idempotency-Key") ?? null;
  if (key !== null && !isValidIdempotencyKey(key)) {
    return c.json({ error: "invalid_idempotency_key" }, 400);
  }

  // Commit-reveal: generate the draw seed now, publish only its hash.
  const seed = generateDrawSeed();
  const seedHash = await sha256Hex(seed);
  const item = await sql.begin(async (tx) => {
    if (key !== null) {
      await tx`select pg_advisory_xact_lock(hashtext(${"item-create:" + key}))`;
      const [existing] = await tx<ItemRow[]>`
        select ${itemColumns(tx)} from items where create_idempotency_key = ${key}`;
      if (existing) return existing;
    }
    const [created] = await tx<ItemRow[]>`
      insert into items (
        title, description, image_url, value_usd, ticket_price_usd, margin_pct,
        ticket_count, reroll_threshold, ends_at, draw_seed_hash, draw_seed_secret,
        category, tags, is_featured, featured_at, starts_at, ticket_price_toman,
        create_idempotency_key
      ) values (
        ${fields.title}, ${fields.description}, ${fields.imageUrl}, ${fields.valueUsd},
        ${fields.ticketPriceUsd}, ${fields.marginPct / FRACTION_TO_PERCENT},
        ${fields.ticketCount}, ${fields.rerollThreshold}, ${fields.endsAt}, ${seedHash}, ${seed},
        ${fields.category}, ${fields.tags}::text[], ${fields.isFeatured},
        ${fields.isFeatured ? new Date() : null}, ${fields.startsAt}, ${price.toman},
        ${key}
      )
      returning ${itemColumns(tx)}
    `;
    if (created) {
      await writeAdminAudit(tx, {
        ...auditActor(c.var.principal),
        action: "item.create",
        entityType: "item",
        entityId: created.id,
        metadata: {
          title: fields.title,
          valueUsd: fields.valueUsd,
          ticketCount: fields.ticketCount,
          rerollThreshold: fields.rerollThreshold,
        },
      });
    }
    return created ?? null;
  });
  if (!item) return c.json({ error: "item_not_created" }, 500);
  return c.json({ item: toItemResponse(item, purgeEnabled(c.env)) }, 201);
});

// PUT: economics (value/price/margin/ticket count) freeze after the first sale, and on
// non-open items entirely; ends_at may only be extended after sales. Title/description/
// image stay editable. Every edit is audit-logged (audit P1).
adminItemsRoute.put("/:id", requireAdminAuth(), async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "invalid_id" }, 400);
  const parsedBody = await parseSchemaBody(c.req, ITEM_WRITE_SCHEMA);
  if (!parsedBody.ok) return c.json({ error: parsedBody.error, field: parsedBody.field }, 400);
  const body = parsedBody.body as ItemWriteBody & Record<string, unknown>;
  const sql = db(c);
  const [current] = await sql<{ ticket_price_usd: string }[]>`
    select ticket_price_usd from items where id = ${id}`;
  if (!current) return c.json({ error: "not_found" }, 404);
  let fields: ValidatedItemFields;
  try {
    fields = validateItemFields(body, {
      requireFutureEndsAt: false,
      ticketPriceUsd: Number(current.ticket_price_usd),
    });
  } catch (err) {
    if (err instanceof ValidationError)
      return c.json({ error: err.code, message: err.message }, 400);
    throw err;
  }

  const result = await sql.begin(async (tx) => {
    const [existing] = await tx<
      ItemRow[]
    >`select ${itemColumns(tx)} from items where id = ${id} for update`;
    if (!existing) return { error: "not_found" as const, status: 404 as const };
    // Raffle Hub: campaign items are locked to their approved snapshot.
    if (existing.campaign_id) {
      return { error: "campaign_locked" as const, status: 409 as const };
    }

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
    // Buyers paid for the prize as described: no bait-and-switch after sales.
    const prizeChanged =
      existing.title !== fields.title ||
      (existing.description ?? null) !== (fields.description ?? null) ||
      (existing.image_url ?? null) !== (fields.imageUrl ?? null);
    if (prizeChanged && existing.tickets_sold > 0) {
      return {
        error: "prize_frozen" as const,
        status: 409 as const,
        message: "Title, description and image are frozen after the first sale.",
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
          ends_at = ${fields.endsAt}, category = ${category}, tags = ${tags}::text[],
          is_featured = ${isFeatured},
          featured_at = case when ${isFeatured} and not is_featured then now()
                             when not ${isFeatured} then null else featured_at end,
          starts_at = ${startsAt}
      where id = ${id}
      returning ${itemColumns(tx)}
    `;
    if (!item) return { error: "not_found" as const, status: 404 as const };
    await writeAdminAudit(tx, {
      ...auditActor(c.var.principal),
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
  return c.json({ item: toItemResponse(result.item, purgeEnabled(c.env)) });
});

adminItemsRoute.patch("/:id/pause", requireAdminAuth(), async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "invalid_id" }, 400);
  const parsedBody = await parseSchemaBody(c.req, EMPTY_BODY_SCHEMA, { allowEmpty: true });
  if (!parsedBody.ok) return c.json({ error: parsedBody.error, field: parsedBody.field }, 400);
  const sql = db(c);
  const result = await sql.begin(async (tx) => {
    const [existing] = await tx<
      ItemRow[]
    >`select ${itemColumns(tx)} from items where id = ${id} for update`;
    if (!existing) return { error: "not_found" as const, status: 404 as const };
    if (existing.status !== "open") {
      return { error: "cannot_pause_non_open_item" as const, status: 409 as const };
    }
    const [item] = await tx<ItemRow[]>`
      update items set is_paused = not is_paused where id = ${id} returning ${itemColumns(tx)}
    `;
    if (!item) return { error: "not_found" as const, status: 404 as const };
    await writeAdminAudit(tx, {
      ...auditActor(c.var.principal),
      action: item.is_paused ? "item.pause" : "item.resume",
      entityType: "item",
      entityId: id,
    });
    return { item };
  });
  if ("error" in result) return c.json({ error: result.error }, result.status);
  return c.json({ item: toItemResponse(result.item, purgeEnabled(c.env)) });
});

adminItemsRoute.delete("/:id", requireAdminAuth(), async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "invalid_id" }, 400);
  const parsedBody = await parseSchemaBody(c.req, EMPTY_BODY_SCHEMA, { allowEmpty: true });
  if (!parsedBody.ok) return c.json({ error: parsedBody.error, field: parsedBody.field }, 400);
  const sql = db(c);
  const result = await sql.begin(async (tx) => {
    const [existing] = await tx<
      ItemRow[]
    >`select ${itemColumns(tx)} from items where id = ${id} for update`;
    if (!existing) return { error: "not_found" as const, status: 404 as const };
    const blocked = deleteBlockReason(existing, purgeEnabled(c.env));
    if (blocked) return { error: blocked, status: 409 as const };
    if (existing.campaign_id) {
      const [campaign] = await tx<{ status: string; escrow_status: string }[]>`
        select status, escrow_status from campaigns where id = ${existing.campaign_id} for update
      `;
      // Not settled yet, or money still held for the sponsor.
      if (campaign?.status === "live" || campaign?.escrow_status === "held") {
        return { error: "campaign_locked" as const, status: 409 as const };
      }
      await tx`update campaigns set item_id = null where id = ${existing.campaign_id}`;
    }
    // Wallet ledger rows are kept, so user balances do not change.
    await tx`delete from draws where item_id = ${id}`;
    await tx`delete from tickets where item_id = ${id}`;
    await tx`delete from watchlist_items where item_id = ${id}`;
    await tx`delete from items where id = ${id}`;
    if (existing.campaign_id) {
      await tx`delete from campaigns where id = ${existing.campaign_id}`;
    }
    await writeAdminAudit(tx, {
      ...auditActor(c.var.principal),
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
  const parsedBody = await parseSchemaBody(c.req, {
    isFeatured: { type: "boolean", error: "invalid_is_featured" },
  });
  if (!parsedBody.ok) return c.json({ error: parsedBody.error, field: parsedBody.field }, 400);
  if (typeof parsedBody.body.isFeatured !== "boolean") {
    return c.json({ error: "invalid_is_featured" }, 400);
  }
  const isFeatured = parsedBody.body.isFeatured;
  const sql = db(c);
  const result = await sql.begin(async (tx) => {
    const [existing] = await tx<
      ItemRow[]
    >`select ${itemColumns(tx)} from items where id = ${id} for update`;
    if (!existing) return { error: "not_found" as const, status: 404 as const };
    const [item] = await tx<ItemRow[]>`
      update items
      set is_featured = ${isFeatured},
          featured_at = case when ${isFeatured} then coalesce(featured_at, now()) else null end
      where id = ${id}
      returning ${itemColumns(tx)}
    `;
    if (!item) return { error: "not_found" as const, status: 404 as const };
    await writeAdminAudit(tx, {
      ...auditActor(c.var.principal),
      action: isFeatured ? "item.feature" : "item.unfeature",
      entityType: "item",
      entityId: id,
    });
    return { item };
  });
  if ("error" in result) return c.json({ error: result.error }, result.status);
  return c.json({ item: toItemResponse(result.item, purgeEnabled(c.env)) });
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
  const parsedBody = await parseSchemaBody(
    c.req,
    {
      title: { type: "string", nullable: true, error: "invalid_title" },
      endsAt: { type: "string", nullable: true, error: "invalid_ends_at" },
      startsAt: { type: "string", nullable: true, error: "invalid_starts_at" },
      isFeatured: { type: "boolean", error: "invalid_is_featured" },
    },
    { allowEmpty: true },
  );
  if (!parsedBody.ok) return c.json({ error: parsedBody.error, field: parsedBody.field }, 400);
  const body = parsedBody.body;
  const key = c.req.header("Idempotency-Key") ?? null;
  if (key !== null && !isValidIdempotencyKey(key)) {
    return c.json({ error: "invalid_idempotency_key" }, 400);
  }
  const sql = db(c);
  const [source] = await sql<ItemRow[]>`select ${itemColumns(sql)} from items where id = ${id}`;
  if (!source) return c.json({ error: "not_found" }, 404);
  if (source.campaign_id) return c.json({ error: "campaign_locked" }, 409);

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
  const price = await loadTicketPrice(sql);
  const valueUsd = Number(source.value_usd);
  const ticketCount = deriveTicketCount(
    valueUsd,
    Number(source.margin_pct) * FRACTION_TO_PERCENT,
    price.usd,
  );
  const item = await sql.begin(async (tx) => {
    // A retried or double-tapped clone returns the first copy.
    if (key !== null) {
      await tx`select pg_advisory_xact_lock(hashtext(${"item-create:" + key}))`;
      const [existing] = await tx<ItemRow[]>`
        select ${itemColumns(tx)} from items where create_idempotency_key = ${key}`;
      if (existing) return existing;
    }
    const [created] = await tx<ItemRow[]>`
      insert into items (
        title, description, image_url, value_usd, ticket_price_usd, margin_pct,
        ticket_count, reroll_threshold, ends_at, draw_seed_hash, draw_seed_secret,
        category, tags, is_featured, featured_at, starts_at, ticket_price_toman,
        create_idempotency_key
      ) values (
        ${title}, ${source.description}, ${source.image_url}, ${source.value_usd},
        ${price.usd}, ${source.margin_pct},
        ${ticketCount}, ${requiredTicketCount(valueUsd, price.usd)}, ${endsAt}, ${seedHash}, ${seed},
        ${source.category}, ${source.tags ?? []}::text[], ${isFeatured},
        ${isFeatured ? new Date() : null}, ${startsAt}, ${price.toman},
        ${key}
      )
      returning ${itemColumns(tx)}
    `;
    if (created) {
      await writeAdminAudit(tx, {
        ...auditActor(c.var.principal),
        action: "item.clone",
        entityType: "item",
        entityId: created.id,
        metadata: { clonedFrom: id, title },
      });
    }
    return created ?? null;
  });
  if (!item) return c.json({ error: "item_not_created" }, 500);
  return c.json({ item: toItemResponse(item, purgeEnabled(c.env)) }, 201);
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
    req: { param: (k: string) => string; text: () => Promise<string> };
    env: Env;
    var: { admin: { sub: string }; principal?: Principal };
    json: (body: unknown, status?: number) => Response;
  }) => {
    const id = c.req.param("id");
    if (!isUuid(id)) return c.json({ error: "invalid_id" }, 400);
    const parsedBody = await parseSchemaBody(c.req, EMPTY_BODY_SCHEMA, { allowEmpty: true });
    if (!parsedBody.ok) return c.json({ error: parsedBody.error, field: parsedBody.field }, 400);
    const sql = db(c);
    const result = await sql.begin(async (tx) => {
      const [existing] = await tx<
        ItemRow[]
      >`select ${itemColumns(tx)} from items where id = ${id} for update`;
      if (!existing) return { error: "not_found" as const, status: 404 as const };
      const decision = action === "pause" ? decidePause(existing) : decideResume(existing);
      if (decision.action === "conflict") {
        return { error: decision.error, status: 409 as const };
      }
      let item = existing;
      if (decision.action !== "noop") {
        const [updated] = await tx<ItemRow[]>`
          update items set is_paused = ${action === "pause"} where id = ${id} returning ${itemColumns(tx)}
        `;
        if (!updated) return { error: "not_found" as const, status: 404 as const };
        item = updated;
      }
      if (decision.action !== "noop" && existing.sponsor_id) {
        const [sponsor] = await tx<{ user_id: string }[]>`
          select user_id from sponsors where id = ${existing.sponsor_id}
        `;
        if (sponsor) {
          await enqueueNotification(tx, {
            userId: sponsor.user_id,
            type: action === "pause" ? "campaign_paused" : "campaign_resumed",
            text: notificationText(action === "pause" ? "campaign_paused" : "campaign_resumed", {
              title: existing.title,
            }),
            metadata: { itemId: id, campaignId: existing.campaign_id },
          });
        }
      }
      await writeAdminAudit(tx, {
        ...auditActor(c.var.principal),
        action: action === "pause" ? "item.pause" : "item.resume",
        entityType: "item",
        entityId: id,
        metadata: { changed: decision.action !== "noop", status: existing.status },
      });
      return { item };
    });
    if ("error" in result) return c.json({ error: result.error }, result.status);
    return c.json({ item: toItemResponse(result.item, purgeEnabled(c.env)) });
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
  const parsedBody = await parseSchemaBody(c.req, EMPTY_BODY_SCHEMA, { allowEmpty: true });
  if (!parsedBody.ok) return c.json({ error: parsedBody.error, field: parsedBody.field }, 400);
  const sql = db(c);
  const result = await sql.begin(async (tx) => {
    const [existing] = await tx<
      ItemRow[]
    >`select ${itemColumns(tx)} from items where id = ${id} for update`;
    if (!existing) return { error: "not_found" as const, status: 404 as const };
    const decision = decideEnd(existing);
    let item = existing;
    if (decision.action === "end") {
      const [updated] = await tx<ItemRow[]>`
        update items
        set status = 'drawing', is_paused = false, ends_at = least(ends_at, now())
        where id = ${id} and status = 'open'
        returning ${itemColumns(tx)}
      `;
      if (!updated) return { error: "not_found" as const, status: 404 as const };
      item = updated;
      await enqueueOutbox(tx, { type: "execute_draw", itemId: id });
    }
    await writeAdminAudit(tx, {
      ...auditActor(c.var.principal),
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
    const [fresh] = await sql<ItemRow[]>`select ${itemColumns(sql)} from items where id = ${id}`;
    if (fresh) return c.json({ item: toItemResponse(fresh, purgeEnabled(c.env)) });
  }
  return c.json({ item: toItemResponse(result.item, purgeEnabled(c.env)) });
});
