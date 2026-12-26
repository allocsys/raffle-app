// Opaque cursor pagination shared by feed/activity/leaderboard/winners/admin lists.
// Cursor = base64url(JSON { v: 1, k: [...sort key values] }). Clients must treat it as
// opaque and pass it back unchanged; a cursor minted for one sort/filter set is only
// meaningful for that same query (routes validate the key shape, not the filter set).

export interface PageParams {
  limit: number;
  cursor: unknown[] | null;
}

export function parseLimit(raw: string | undefined, fallback = 20, max = 100): number | null {
  if (raw === undefined || raw === "") return fallback;
  if (!/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > max) return null;
  return n;
}

export function encodeCursor(key: unknown[]): string {
  return Buffer.from(JSON.stringify({ v: 1, k: key }), "utf8").toString("base64url");
}

/** Returns the key array, or null when the cursor is malformed. `undefined` = no cursor. */
export function decodeCursor(raw: string | undefined): unknown[] | null | undefined {
  if (raw === undefined || raw === "") return undefined;
  if (raw.length > 512 || !/^[A-Za-z0-9_-]+$/.test(raw)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as {
      v?: unknown;
      k?: unknown;
    };
    if (parsed.v !== 1 || !Array.isArray(parsed.k) || parsed.k.length === 0 || parsed.k.length > 8) {
      return null;
    }
    if (!parsed.k.every((v) => ["string", "number", "boolean"].includes(typeof v) || v === null)) {
      return null;
    }
    return parsed.k;
  } catch {
    return null;
  }
}

/** Parse ?limit=&cursor= ; returns null on invalid input (route responds 400). */
export function parsePageParams(
  query: (key: string) => string | undefined,
  fallbackLimit = 20,
  maxLimit = 100,
): PageParams | null {
  const limit = parseLimit(query("limit"), fallbackLimit, maxLimit);
  if (limit === null) return null;
  const cursor = decodeCursor(query("cursor"));
  if (cursor === null) return null;
  return { limit, cursor: cursor ?? null };
}

/** Slice a limit+1 result set into a page + nextCursor (null when exhausted). */
export function pageResult<T>(
  rows: T[],
  limit: number,
  keyOf: (row: T) => unknown[],
): { page: T[]; nextCursor: string | null } {
  if (rows.length <= limit) return { page: rows, nextCursor: null };
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return { page, nextCursor: last ? encodeCursor(keyOf(last)) : null };
}

export function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}
export function isIsoDateString(v: unknown): v is string {
  return typeof v === "string" && !Number.isNaN(Date.parse(v));
}
