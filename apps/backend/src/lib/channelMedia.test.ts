import { describe, expect, it } from "vitest";
import { displayImageUrl } from "@/lib/channelMedia";
import { isTelegramPageUrl } from "@/lib/sponsor";

describe("displayImageUrl", () => {
  it("keeps a sponsor-supplied image", () => {
    expect(displayImageUrl("https://cdn.example.com/a.jpg", "nyzvpn")).toBe(
      "https://cdn.example.com/a.jpg",
    );
  });

  it("falls back to the channel picture for empty or channel-link images", () => {
    for (const url of [null, undefined, "", "https://t.me/nyzvpn", "https://telegram.me/nyzvpn"]) {
      expect(displayImageUrl(url, "nyzvpn")).toBe("/api/sponsors/nyzvpn/avatar");
    }
  });

  it("returns null for platform items without an image", () => {
    expect(displayImageUrl(null, null)).toBeNull();
  });

  it("does not treat look-alike hosts as Telegram pages", () => {
    expect(isTelegramPageUrl("https://t.me.example.com/a.png")).toBe(false);
    expect(isTelegramPageUrl("https://www.t.me/nyzvpn")).toBe(true);
  });
});
