// Item 23: microsecond cursor precision -- same-millisecond rows must
// neither skip nor duplicate across pages.
import { describe, expect, it } from "vitest";
import {
  cursorTimestamp,
  decodeCursor,
  encodeCursor,
  isCursorTimestamp,
  pageResult,
  parseLimit,
  parsePageParams,
} from "./pagination";

describe("cursor timestamps", () => {
  it("preserves microsecond text from SQL cursor_ts", () => {
    expect(cursorTimestamp({ cursor_ts: "2026-12-27T01:02:03.123456Z" }, new Date())).toBe(
      "2026-12-27T01:02:03.123456Z",
    );
    expect(isCursorTimestamp("2026-12-27T01:02:03.123456Z")).toBe(true);
    expect(isCursorTimestamp("2026-12-27T01:02:03.123Z")).toBe(true); // legacy ms cursor
    expect(isCursorTimestamp("2026-12-27")).toBe(false);
    expect(isCursorTimestamp("0x10")).toBe(false);
    expect(isCursorTimestamp(123)).toBe(false);
  });
  it("falls back to millisecond ISO only without cursor_ts", () => {
    const d = new Date("2026-12-27T01:02:03.123Z");
    expect(cursorTimestamp({}, d)).toBe("2026-12-27T01:02:03.123Z");
    expect(cursorTimestamp({}, null)).toBeNull();
  });
  it("limit parsing is strict decimal", () => {
    expect(parseLimit("10")).toBe(10);
    for (const bad of ["0x10", "1.5", " 10", "-1", "0", "101", "1e2"]) {
      expect(parseLimit(bad), bad).toBeNull();
    }
    expect(parseLimit(undefined, 200, 500)).toBe(200);
    expect(parseLimit("500", 200, 500)).toBe(500);
    expect(parseLimit("501", 200, 500)).toBeNull();
  });
});

// Simulate the SQL keyset predicate `(created_at, id) < (cursor_ts, cursor_id)`
// with microsecond-precision timestamp strings (lexicographic = chronological
// for fixed-width UTC text) over rows that all share one millisecond.
describe("same-millisecond keyset paging", () => {
  interface Row {
    id: string;
    cursor_ts: string;
    created_at: Date;
  }
  const rows: Row[] = [
    { id: "00000000-0000-4000-8000-000000000005", cursor_ts: "2026-12-27T01:02:03.123900Z" },
    { id: "00000000-0000-4000-8000-000000000004", cursor_ts: "2026-12-27T01:02:03.123700Z" },
    { id: "00000000-0000-4000-8000-000000000003", cursor_ts: "2026-12-27T01:02:03.123500Z" },
    { id: "00000000-0000-4000-8000-000000000002", cursor_ts: "2026-12-27T01:02:03.123500Z" },
    { id: "00000000-0000-4000-8000-000000000001", cursor_ts: "2026-12-27T01:02:03.123100Z" },
  ].map((r) => ({ ...r, created_at: new Date("2026-12-27T01:02:03.123Z") }));

  // Chronological compare: pad fractional seconds to microseconds
  // (lexicographic alone would misorder .123Z vs .123500Z).
  const tsKey = (ts: string) =>
    ts.replace(/\.(\d+)Z$/, (_, frac: string) => `.${frac.padEnd(6, "0")}Z`);
  function fetchPage(cursor: unknown[] | null, limit: number) {
    const eligible = rows.filter((r) => {
      if (!cursor) return true;
      const [ts, id] = cursor as [string, string];
      return tsKey(r.cursor_ts) < tsKey(ts) || (tsKey(r.cursor_ts) === tsKey(ts) && r.id < id);
    });
    return pageResult(eligible, limit, (r) => [cursorTimestamp(r, r.created_at), r.id]);
  }

  it("walks every same-ms row exactly once (limit 2)", () => {
    const seen: string[] = [];
    let cursor: unknown[] | null = null;
    for (let guard = 0; guard < 10; guard++) {
      const { page, nextCursor } = fetchPage(cursor, 2);
      seen.push(...page.map((r) => r.id));
      if (!nextCursor) break;
      cursor = decodeCursor(nextCursor) ?? null;
      expect(cursor).not.toBeNull();
    }
    expect(seen).toEqual(rows.map((r) => r.id)); // no skip, no dupe, order kept
    expect(new Set(seen).size).toBe(rows.length);
  });

  it("millisecond truncation would have skipped rows (regression guard)", () => {
    // Old behaviour: cursor ts = Date.toISOString() (.123000) -- rows at
    // .123500/.123700 sort before the boundary row but fail the predicate.
    const truncated: unknown[] = ["2026-12-27T01:02:03.123Z", rows[1]!.id];
    const { page } = fetchPage(truncated, 10);
    expect(page.map((r) => r.id)).toEqual([]);
  });

  it("cursor round-trips through parsePageParams", () => {
    const encoded = encodeCursor(["2026-12-27T01:02:03.123456Z", rows[0]!.id]);
    const parsed = parsePageParams((k) => (k === "cursor" ? encoded : "2"), 20, 100);
    expect(parsed).toEqual({
      limit: 2,
      cursor: ["2026-12-27T01:02:03.123456Z", rows[0]!.id],
    });
  });
});
