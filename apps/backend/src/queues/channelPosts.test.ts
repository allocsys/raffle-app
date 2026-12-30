import { describe, expect, it } from "vitest";
import {
  CHANNEL_POST_MAX_ATTEMPTS,
  botAdminVerified,
  channelPostDeepLink,
  dedupeKey,
  maskWinnerName,
  parseOptInMetadata,
  renderChannelPost,
  shouldPostEvent,
  type ShouldPostInput,
} from "./channelPosts";

const NOW = new Date("2026-12-30T00:00:00Z");
const verifiedSponsor = {
  status: "verified",
  reverifyRequired: false,
  botVerifiedAt: new Date("2026-12-01T00:00:00Z"),
  channelId: -100123,
};

function input(overrides: Partial<ShouldPostInput> = {}): ShouldPostInput {
  return {
    event: "live",
    optIn: true,
    platformEnabled: false,
    sponsor: verifiedSponsor,
    campaignStatus: "live",
    itemStatus: "open",
    endsAt: new Date(NOW.getTime() + 48 * 3600_000),
    now: NOW,
    ticketsSold: 10,
    ticketCount: 100,
    winnerPresent: false,
    ...overrides,
  };
}

describe("dedupe keys", () => {
  it("shapes sponsor and platform keys per campaign+event", () => {
    expect(dedupeKey("c1", "live")).toBe("channel-post:c1:live");
    expect(dedupeKey("c1", "winner", true)).toBe("channel-post:platform:c1:winner");
    expect(dedupeKey("c1", "live")).not.toBe(dedupeKey("c1", "live", true));
  });
  it("deep link follows the startapp campaign pattern", () => {
    expect(channelPostDeepLink("@SpinLetbot", "item-1")).toBe(
      "https://t.me/SpinLetbot?startapp=campaign_item-1",
    );
    expect(channelPostDeepLink(null, "item-1")).toContain("t.me/SpinLetbot?");
  });
});

describe("botAdminVerified", () => {
  it("requires verified + no reverify + bot stamp + channel id", () => {
    expect(botAdminVerified(verifiedSponsor)).toBe(true);
    expect(botAdminVerified({ ...verifiedSponsor, status: "pending" })).toBe(false);
    expect(botAdminVerified({ ...verifiedSponsor, reverifyRequired: true })).toBe(false);
    expect(botAdminVerified({ ...verifiedSponsor, botVerifiedAt: null })).toBe(false);
    expect(botAdminVerified({ ...verifiedSponsor, channelId: null })).toBe(false);
    expect(botAdminVerified(null)).toBe(false);
  });
});

describe("shouldPostEvent guard matrix", () => {
  it("no opt-in => no post (default off)", () => {
    expect(shouldPostEvent(input({ optIn: false }))).toEqual({ ok: false, reason: "opt_in_off" });
    expect(parseOptInMetadata(null)).toEqual({ optIn: false, language: "en" });
    expect(parseOptInMetadata({ optIn: true, language: "fa" })).toEqual({
      optIn: true,
      language: "fa",
    });
  });
  it("opt-in but bot not admin / reverify => no post", () => {
    expect(
      shouldPostEvent(input({ sponsor: { ...verifiedSponsor, reverifyRequired: true } })).ok,
    ).toBe(false);
    expect(
      shouldPostEvent(input({ sponsor: { ...verifiedSponsor, botVerifiedAt: null } })),
    ).toEqual({ ok: false, reason: "bot_not_admin" });
  });
  it("live only when campaign live", () => {
    expect(shouldPostEvent(input()).ok).toBe(true);
    expect(shouldPostEvent(input({ campaignStatus: "awaiting_escrow" })).ok).toBe(false);
  });
  it("ending_soon window edges: (0, 24h] and open only", () => {
    const at = (ms: number) =>
      shouldPostEvent(input({ event: "ending_soon", endsAt: new Date(NOW.getTime() + ms) })).ok;
    expect(at(24 * 3600_000)).toBe(true);
    expect(at(24 * 3600_000 + 1)).toBe(false);
    expect(at(1)).toBe(true);
    expect(at(0)).toBe(false);
    expect(at(-3600_000)).toBe(false);
    expect(
      shouldPostEvent(
        input({
          event: "ending_soon",
          itemStatus: "sold_out",
          endsAt: new Date(NOW.getTime() + 3600_000),
        }),
      ).ok,
    ).toBe(false);
  });
  it("sold_out only when full or item sold_out", () => {
    expect(shouldPostEvent(input({ event: "sold_out" })).ok).toBe(false);
    expect(shouldPostEvent(input({ event: "sold_out", ticketsSold: 100 })).ok).toBe(true);
    expect(shouldPostEvent(input({ event: "sold_out", itemStatus: "sold_out" })).ok).toBe(true);
  });
  it("winner only after settlement with a winner", () => {
    const winner = { event: "winner" as const, winnerPresent: true, itemStatus: "completed" };
    expect(shouldPostEvent(input({ ...winner, campaignStatus: "live" }))).toEqual({
      ok: false,
      reason: "not_settled",
    });
    expect(shouldPostEvent(input({ ...winner, campaignStatus: "settled" })).ok).toBe(true);
    expect(
      shouldPostEvent(input({ ...winner, campaignStatus: "settled", winnerPresent: false })).ok,
    ).toBe(false);
    expect(
      shouldPostEvent(input({ ...winner, campaignStatus: "settled", itemStatus: "open" })).ok,
    ).toBe(false);
  });
  it("refund only once refunded", () => {
    expect(shouldPostEvent(input({ event: "refund" })).ok).toBe(false);
    expect(
      shouldPostEvent(
        input({ event: "refund", campaignStatus: "refunded", itemStatus: "refunded" }),
      ).ok,
    ).toBe(true);
  });
  it("platform toggle off => no platform post; on replaces opt-in/bot-admin", () => {
    expect(shouldPostEvent(input({ platform: true, platformEnabled: false }))).toEqual({
      ok: false,
      reason: "platform_disabled",
    });
    expect(
      shouldPostEvent(input({ platform: true, platformEnabled: true, optIn: false, sponsor: null }))
        .ok,
    ).toBe(true);
    // Platform posts still obey event-state validity.
    expect(
      shouldPostEvent(
        input({ platform: true, platformEnabled: true, event: "winner", winnerPresent: true }),
      ).ok,
    ).toBe(false);
  });
});

describe("templates EN/FA + masked winner", () => {
  const data = {
    title: "Phone raffle",
    prizeValueUsd: 200,
    ticketPriceUsd: 1,
    endsAt: new Date("2027-01-05T00:00:00Z"),
    ticketsSold: 42,
    ticketCount: 230,
    winnerName: maskWinnerName("Sara", "sara_k"),
  };
  it("masks username to first letter, never an id", () => {
    expect(data.winnerName).toBe("Sara (@s***)");
    expect(maskWinnerName(null, "sara_k")).toBe("@s***");
    expect(maskWinnerName("Sara", null)).toBe("Sara");
    expect(maskWinnerName(null, null)).toBe("Winner");
  });
  it("renders all five events in both languages", () => {
    for (const event of ["live", "ending_soon", "sold_out", "winner", "refund"] as const) {
      for (const language of ["en", "fa"] as const) {
        const text = renderChannelPost(event, language, data);
        expect(text.title).toContain("Phone raffle");
        expect(text.body).toContain("$200.00");
        expect(text.buttonText.length).toBeGreaterThan(0);
      }
    }
    expect(renderChannelPost("winner", "en", data).body).toContain("Sara (@s***)");
    expect(renderChannelPost("winner", "en", data).body).not.toContain("sara_k");
    expect(renderChannelPost("live", "fa", data).buttonText).toBe("شرکت در قرعه‌کشی");
  });
  it("retry bound is the consumer notification bound", () => {
    expect(CHANNEL_POST_MAX_ATTEMPTS).toBe(5);
  });
});

describe("live post waits for a scheduled start", () => {
  it("holds the post until the item has started", () => {
    expect(shouldPostEvent(input({ startsAt: new Date(NOW.getTime() + 3600_000) }))).toEqual({
      ok: false,
      reason: "not_started",
    });
    expect(shouldPostEvent(input({ startsAt: NOW })).ok).toBe(true);
    expect(shouldPostEvent(input({ startsAt: null })).ok).toBe(true);
  });
});
