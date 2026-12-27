import { describe, expect, it } from "vitest";
import { displayImageUrl } from "@/lib/channelMedia";

describe("displayImageUrl", () => {
  it("always shows the channel picture for sponsored listings", () => {
    for (const url of [null, "", "https://t.me/nyzvpn", "https://cdn.example.com/a.jpg"]) {
      expect(displayImageUrl(url, "nyzvpn")).toBe("/api/sponsors/nyzvpn/avatar");
    }
  });

  it("keeps the image of platform listings", () => {
    expect(displayImageUrl("https://cdn.example.com/a.jpg", null)).toBe(
      "https://cdn.example.com/a.jpg",
    );
    expect(displayImageUrl(null, null)).toBeNull();
  });
});
