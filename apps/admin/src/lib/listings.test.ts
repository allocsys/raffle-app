import { describe, expect, it } from "vitest";
import {
  filterListings,
  isValidSlug,
  parseTagsInput,
  sortListings,
  type Listing,
} from "./listings";

function listing(partial: Partial<Listing>): Listing {
  return {
    id: "1", title: "Phone", description: "", imageUrl: null, valueUsd: 100,
    marginPct: 15, ticketPriceUsd: 1, ticketCount: 115, ticketsSold: 0,
    status: "active", rerollThreshold: 100, endsAt: "2027-01-01T00:00:00Z",
    ...partial,
  };
}

const items = [
  listing({ id: "a", title: "iPhone 16", category: "phones", tags: ["apple"], ticketsSold: 50, endsAt: "2027-01-03T00:00:00Z", createdAt: "2026-12-20T00:00:00Z" }),
  listing({ id: "b", title: "Car", category: "cars", status: "paused", ticketsSold: 5, endsAt: "2027-01-01T00:00:00Z", createdAt: "2026-12-22T00:00:00Z" }),
  listing({ id: "c", title: "Cash prize", isFeatured: true, ticketsSold: 90, endsAt: "2027-01-02T00:00:00Z", createdAt: "2026-12-21T00:00:00Z" }),
];

describe("filterListings", () => {
  it("searches title, category and tags", () => {
    expect(filterListings(items, "apple", "all").map((l) => l.id)).toEqual(["a"]);
    expect(filterListings(items, "cars", "all").map((l) => l.id)).toEqual(["b"]);
  });
  it("filters by status and featured", () => {
    expect(filterListings(items, "", "paused").map((l) => l.id)).toEqual(["b"]);
    expect(filterListings(items, "", "featured").map((l) => l.id)).toEqual(["c"]);
    expect(filterListings(items, "", "all")).toHaveLength(3);
  });
});

describe("sortListings", () => {
  it("keeps featured first, then the chosen sort", () => {
    expect(sortListings(items, "ending").map((l) => l.id)).toEqual(["c", "b", "a"]);
    expect(sortListings(items, "sold").map((l) => l.id)).toEqual(["c", "a", "b"]);
    expect(sortListings(items, "newest").map((l) => l.id)).toEqual(["c", "b", "a"]);
  });
  it("does not mutate the input", () => {
    const before = items.map((l) => l.id);
    sortListings(items, "sold");
    expect(items.map((l) => l.id)).toEqual(before);
  });
});

describe("slug helpers", () => {
  it("validates slugs like the backend", () => {
    expect(isValidSlug("phones")).toBe(true);
    expect(isValidSlug("gift-cards_2")).toBe(true);
    expect(isValidSlug("Gift Cards")).toBe(false);
    expect(isValidSlug("-bad")).toBe(false);
    expect(isValidSlug("")).toBe(false);
  });
  it("parses tag input, capped at 10", () => {
    expect(parseTagsInput("Apple, iphone ,, flagship")).toEqual(["apple", "iphone", "flagship"]);
    expect(parseTagsInput(Array.from({ length: 15 }, (_, i) => `t${i}`).join(","))).toHaveLength(10);
  });
});
