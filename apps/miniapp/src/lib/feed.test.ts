import { describe, expect, it } from "vitest";
import {
  countdownParts,
  feedCategories,
  filterFeedItems,
  formatPct,
  isAlmostFull,
  isSponsoredItem,
  progressPct,
  sortFeedItems,
  ticketsLeft,
  winChancePct,
} from "@/lib/feed";
import type { Item } from "@/components/ItemCard";

function item(partial: Partial<Item>): Item {
  return {
    id: "1",
    title: "Prize",
    priceUsd: 1,
    priceToman: 0,
    oddsDenominator: 100,
    timeLeftLabel: "",
    ticketsSold: 0,
    ticketsTotal: 100,
    watchlisted: false,
    ...partial,
  };
}

describe("ticketsLeft / progressPct / isAlmostFull", () => {
  it("clamps and rounds", () => {
    expect(ticketsLeft(item({ ticketsSold: 120 }))).toBe(0);
    expect(progressPct(item({ ticketsSold: 1, ticketsTotal: 3 }))).toBe(33);
    expect(progressPct(item({ ticketsTotal: 0 }))).toBe(0);
  });
  it("flags urgency at 80% or <=10 left, not when sold out", () => {
    expect(isAlmostFull(item({ ticketsSold: 80 }))).toBe(true);
    expect(isAlmostFull(item({ ticketsSold: 5, ticketsTotal: 12 }))).toBe(true);
    expect(isAlmostFull(item({ ticketsSold: 100 }))).toBe(false);
    expect(isAlmostFull(item({ ticketsSold: 10 }))).toBe(false);
  });
});

describe("winChancePct / formatPct", () => {
  it("uses sold+qty pool capped at total", () => {
    expect(winChancePct(1, 0, 100)).toBe(100);
    expect(winChancePct(5, 45, 100)).toBe(10);
    expect(winChancePct(10, 95, 100)).toBe(10);
    expect(winChancePct(0, 10, 100)).toBe(0);
  });
  it("formats small percentages", () => {
    expect(formatPct(0)).toBe("0%");
    expect(formatPct(0.04)).toBe("<0.1%");
    expect(formatPct(2.34)).toBe("2.3%");
    expect(formatPct(42.6)).toBe("43%");
  });
});

describe("countdownParts", () => {
  it("splits and marks ended", () => {
    expect(countdownParts(90061000)).toEqual({
      days: 1,
      hours: 1,
      minutes: 1,
      seconds: 1,
      ended: false,
    });
    expect(countdownParts(0).ended).toBe(true);
    expect(countdownParts(-5).seconds).toBe(0);
  });
});

describe("filter / sort / categories", () => {
  const items = [
    item({ id: "a", title: "iPhone 16", priceUsd: 2, endsAt: 300, ticketsSold: 90, category: "Tech" }),
    item({ id: "b", title: "Gold coin", priceUsd: 1, endsAt: 100, ticketsSold: 10, category: "Gold" }),
    item({ id: "c", title: "Headphones", priceUsd: 3, endsAt: 200, ticketsSold: 50, oddsDenominator: 50 }),
  ];
  it("searches title/description/category and filters category", () => {
    expect(filterFeedItems(items, "iphone", null).map((i) => i.id)).toEqual(["a"]);
    expect(filterFeedItems(items, "", "Gold").map((i) => i.id)).toEqual(["b"]);
    expect(filterFeedItems(items, "zzz", null)).toEqual([]);
  });
  it("sorts each way without mutating input", () => {
    expect(sortFeedItems(items, "ending").map((i) => i.id)).toEqual(["b", "c", "a"]);
    expect(sortFeedItems(items, "priceAsc").map((i) => i.id)).toEqual(["b", "a", "c"]);
    expect(sortFeedItems(items, "priceDesc").map((i) => i.id)).toEqual(["c", "a", "b"]);
    expect(sortFeedItems(items, "popular").map((i) => i.id)).toEqual(["a", "c", "b"]);
    expect(sortFeedItems(items, "odds").map((i) => i.id)).toEqual(["c", "a", "b"]);
    expect(items[0].id).toBe("a");
  });
  it("derives categories only when present", () => {
    expect(feedCategories(items)).toEqual(["Gold", "Tech"]);
    expect(feedCategories([item({})])).toEqual([]);
  });
});

describe("sponsored source filter", () => {
  const items = [
    item({ id: "a", title: "iPhone 16", category: "Tech", sponsor: { channelTitle: "Tech Chan", username: "techchan" } }),
    item({ id: "b", title: "Gold coin", category: "Gold", sponsor: null }),
    item({ id: "c", title: "Headphones", category: "Tech" }),
    item({ id: "d", title: "Watch", category: "Gold", sponsor: { username: "goldchan" } }),
  ];
  it("isSponsoredItem is sponsor != null", () => {
    expect(items.map(isSponsoredItem)).toEqual([true, false, false, true]);
  });
  it("sponsored composes with category and search; all is the default", () => {
    expect(filterFeedItems(items, "", null, "sponsored").map((i) => i.id)).toEqual(["a", "d"]);
    expect(filterFeedItems(items, "", "Tech", "sponsored").map((i) => i.id)).toEqual(["a"]);
    expect(filterFeedItems(items, "watch", null, "sponsored").map((i) => i.id)).toEqual(["d"]);
    expect(filterFeedItems(items, "gold", null, "sponsored").map((i) => i.id)).toEqual(["d"]);
    expect(filterFeedItems(items, "", null, "all")).toHaveLength(4);
    expect(filterFeedItems(items, "", null)).toHaveLength(4);
  });
  it("search matches sponsor channel title and @username", () => {
    expect(filterFeedItems(items, "tech chan", null).map((i) => i.id)).toEqual(["a"]);
    expect(filterFeedItems(items, "@goldchan", null).map((i) => i.id)).toEqual(["d"]);
  });
  it("empty when no sponsored items match", () => {
    expect(filterFeedItems(items, "zzz", null, "sponsored")).toEqual([]);
    expect(filterFeedItems([items[1]], "", null, "sponsored")).toEqual([]);
  });
});
