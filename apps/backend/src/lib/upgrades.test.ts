import { describe, expect, it } from "vitest";
import { escapeLike, normalizeSlug, normalizeTags, parseFeedQuery } from "@/lib/discovery";
import {
  decodeCursor,
  encodeCursor,
  pageResult,
  parseLimit,
  parsePageParams,
} from "@/lib/pagination";
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  notificationCategory,
  parsePreferencesUpdate,
  shouldDeliver,
} from "@/lib/notificationPrefs";
import { parseActivityQuery } from "@/api/routes/activity";

const queryOf = (params: Record<string, string>) => (k: string) => params[k];

describe("discovery parsing", () => {
  it("defaults to ending_soon with no filters", () => {
    const r = parseFeedQuery(queryOf({}));
    expect(r).toEqual({
      ok: true,
      value: {
        q: null,
        category: null,
        tag: null,
        featuredOnly: false,
        sponsored: null,
        sort: "ending_soon",
      },
    });
  });
  it("accepts sorts and aliases, rejects unknown sort", () => {
    expect(parseFeedQuery(queryOf({ sort: "most_popular" })).ok).toBe(true);
    const alias = parseFeedQuery(queryOf({ sort: "price" }));
    expect(alias.ok && alias.value.sort).toBe("price_asc");
    expect(parseFeedQuery(queryOf({ sort: "random" }))).toEqual({
      ok: false,
      error: "invalid_sort",
    });
  });
  it("normalises category/tag and rejects garbage", () => {
    const r = parseFeedQuery(
      queryOf({ category: "Tech Gadgets", tag: "Hot Deal", featured: "true" }),
    );
    expect(r.ok && r.value.category).toBe("tech-gadgets");
    expect(r.ok && r.value.tag).toBe("hot-deal");
    expect(r.ok && r.value.featuredOnly).toBe(true);
    expect(parseFeedQuery(queryOf({ category: "!!!" })).ok).toBe(false);
    expect(parseFeedQuery(queryOf({ featured: "yes" })).ok).toBe(false);
    expect(parseFeedQuery(queryOf({ q: "x".repeat(101) })).ok).toBe(false);
  });
  it("slug/tag normalisation", () => {
    expect(normalizeSlug("  Phones & Tablets ")).toBe("phones-tablets");
    expect(normalizeSlug("")).toBeNull();
    expect(normalizeSlug("گوشی موبایل")).toBe("گوشی-موبایل");
    expect(normalizeSlug("کتاب\u200cها")).toBe("کتاب\u200cها");
    expect(normalizeSlug(42)).toBeNull();
    expect(normalizeTags(["Hot", "hot", "New Arrival"])).toEqual(["hot", "new-arrival"]);
    expect(normalizeTags(Array(11).fill("a"))).toBeNull();
    expect(normalizeTags("hot")).toBeNull();
    expect(normalizeTags(undefined)).toEqual([]);
  });
  it("escapes LIKE wildcards in search terms", () => {
    expect(escapeLike("50%_off\\")).toBe("50\\%\\_off\\\\");
  });
});

describe("cursor pagination", () => {
  it("round-trips keys and rejects malformed cursors", () => {
    const cursor = encodeCursor([0, "2026-12-27T00:00:00.000Z", "abc"]);
    expect(decodeCursor(cursor)).toEqual([0, "2026-12-27T00:00:00.000Z", "abc"]);
    expect(decodeCursor(undefined)).toBeUndefined();
    expect(decodeCursor("not!base64")).toBeNull();
    expect(decodeCursor(Buffer.from('{"v":2,"k":[1]}').toString("base64url"))).toBeNull();
    expect(decodeCursor(Buffer.from('{"v":1,"k":[]}').toString("base64url"))).toBeNull();
  });
  it("validates limit bounds", () => {
    expect(parseLimit(undefined)).toBe(20);
    expect(parseLimit("1")).toBe(1);
    expect(parseLimit("0")).toBeNull();
    expect(parseLimit("101")).toBeNull();
    expect(parseLimit("1.5")).toBeNull();
    expect(parseLimit("-3")).toBeNull();
  });
  it("pageResult emits nextCursor only when more rows exist", () => {
    const rows = [{ id: 1 }, { id: 2 }, { id: 3 }];
    const first = pageResult(rows, 2, (r) => [r.id]);
    expect(first.page).toHaveLength(2);
    expect(decodeCursor(first.nextCursor ?? undefined)).toEqual([2]);
    const last = pageResult(rows.slice(0, 2), 2, (r) => [r.id]);
    expect(last.nextCursor).toBeNull();
  });
  it("parsePageParams rejects bad cursor/limit", () => {
    expect(parsePageParams(queryOf({ limit: "abc" }))).toBeNull();
    expect(parsePageParams(queryOf({ cursor: "%%%" }))).toBeNull();
    expect(parsePageParams(queryOf({}))).toEqual({ limit: 20, cursor: null });
  });
});

describe("notification preferences", () => {
  it("maps types to categories", () => {
    expect(notificationCategory("draw_won")).toBe("drawResults");
    expect(notificationCategory("topup_rejected")).toBe("walletActivity");
    expect(notificationCategory("withdrawal_paid")).toBe("walletActivity");
    expect(notificationCategory("kyc_approved")).toBe("walletActivity");
    expect(notificationCategory("promo_new_item")).toBe("marketing");
  });
  it("defaults: draw+wallet on, marketing off", () => {
    expect(shouldDeliver("draw_won", DEFAULT_NOTIFICATION_PREFERENCES)).toBe(true);
    expect(shouldDeliver("promo_x", DEFAULT_NOTIFICATION_PREFERENCES)).toBe(false);
    expect(
      shouldDeliver("draw_won", { ...DEFAULT_NOTIFICATION_PREFERENCES, drawResults: false }),
    ).toBe(false);
  });
  it("validates partial updates strictly", () => {
    expect(parsePreferencesUpdate({ marketing: true })).toEqual({
      ok: true,
      value: { marketing: true },
    });
    expect(parsePreferencesUpdate({})).toEqual({ ok: false, error: "invalid_preferences" });
    expect(parsePreferencesUpdate({ drawResults: "yes" }).ok).toBe(false);
    expect(parsePreferencesUpdate({ telegramId: 1 }).ok).toBe(false);
  });
});

describe("wallet activity query", () => {
  it("accepts type/direction/date filters", () => {
    const r = parseActivityQuery(
      queryOf({ type: "payout", direction: "credit", from: "2026-12-01T00:00:00Z", limit: "10" }),
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.type).toBe("payout");
      expect(r.value.limit).toBe(10);
    }
  });
  it("rejects invalid filter values", () => {
    expect(parseActivityQuery(queryOf({ type: "bogus" })).ok).toBe(false);
    expect(parseActivityQuery(queryOf({ direction: "sideways" })).ok).toBe(false);
    expect(parseActivityQuery(queryOf({ from: "yesterday" })).ok).toBe(false);
    expect(parseActivityQuery(queryOf({ cursor: "%%%" })).ok).toBe(false);
  });
});
