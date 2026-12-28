// Discovery query parsing/validation (feed search, category/tags, sort) and
// category/tag normalisation shared by the feed and admin item writes. Pure + tested.

export const FEED_SORTS = [
  "ending_soon",
  "newest",
  "most_popular",
  "price_asc",
  "price_desc",
] as const;
export type FeedSort = (typeof FEED_SORTS)[number];

export interface FeedQuery {
  q: string | null;
  category: string | null;
  tag: string | null;
  featuredOnly: boolean;
  /** null = all, true = sponsored only, false = platform only. */
  sponsored: boolean | null;
  sort: FeedSort;
}

// Any script (e.g. Persian); \u200c is the zero-width non-joiner Persian words use.
const SLUG_RE = /^[\p{L}\p{N}][\p{L}\p{M}\p{N}_\u200c-]{0,63}$/u;

/** Normalise a category/tag slug: lowercase, spaces -> -, strip other punctuation. */
export function normalizeSlug(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^\p{L}\p{M}\p{N}_\u200c-]/gu, "")
    .replace(/-{2,}/g, "-")
    .replace(/^[-_\u200c]+|[-_\u200c]+$/g, "");
  return SLUG_RE.test(slug) ? slug : null;
}

/** Validate/normalise an admin-supplied tags array (max 10, deduped slugs). */
export function normalizeTags(raw: unknown): string[] | null {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > 10) return null;
  const tags: string[] = [];
  for (const entry of raw) {
    const slug = normalizeSlug(entry);
    if (!slug) return null;
    if (!tags.includes(slug)) tags.push(slug);
  }
  return tags;
}

/** Escape a user search term for ILIKE ... ESCAPE '\'. */
export function escapeLike(term: string): string {
  return term.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

export function parseFeedQuery(
  query: (key: string) => string | undefined,
): { ok: true; value: FeedQuery } | { ok: false; error: string } {
  const rawQ = query("q")?.trim() ?? "";
  if (rawQ.length > 100) return { ok: false, error: "invalid_query" };
  const q = rawQ ? rawQ : null;

  const rawCategory = query("category");
  const category = rawCategory ? normalizeSlug(rawCategory) : null;
  if (rawCategory && !category) return { ok: false, error: "invalid_category" };

  const rawTag = query("tag");
  const tag = rawTag ? normalizeSlug(rawTag) : null;
  if (rawTag && !tag) return { ok: false, error: "invalid_tag" };

  const rawFeatured = query("featured");
  if (rawFeatured !== undefined && !["true", "false", "1", "0"].includes(rawFeatured)) {
    return { ok: false, error: "invalid_featured" };
  }
  const featuredOnly = rawFeatured === "true" || rawFeatured === "1";

  const rawSponsored = query("sponsored");
  if (rawSponsored !== undefined && !["true", "false", "1", "0"].includes(rawSponsored)) {
    return { ok: false, error: "invalid_sponsored" };
  }
  const sponsored =
    rawSponsored === undefined ? null : rawSponsored === "true" || rawSponsored === "1";

  const rawSort = query("sort") ?? "ending_soon";
  const sortAlias: Record<string, FeedSort> = { price: "price_asc", popular: "most_popular" };
  const sort = (sortAlias[rawSort] ?? rawSort) as FeedSort;
  if (!FEED_SORTS.includes(sort)) return { ok: false, error: "invalid_sort" };

  return { ok: true, value: { q, category, tag, featuredOnly, sponsored, sort } };
}
