import { describe, expect, it } from "vitest";
import {
  sponsorVerificationApiEnabled,
  verifyChannelAdmin,
  type TelegramApiFetch,
} from "@/lib/sponsorVerify";

function fakeFetch(responses: Record<string, unknown>): TelegramApiFetch {
  return async (url) => {
    const method = url.split("/").pop() ?? "";
    const body = responses[method];
    return { json: async () => body ?? { ok: false, description: "not found" } };
  };
}

const base = {
  botToken: "123456:abcdefghijklmnopqrstuvwxyz0123456789",
  channelUsername: "mychannel",
  requesterTelegramId: 42,
};

describe("verifyChannelAdmin", () => {
  it("verifies when requester and bot are both channel admins", async () => {
    const fetchFn = fakeFetch({
      getChat: { ok: true, result: { id: -100123, title: "My Channel", type: "channel" } },
      getChatMember: { ok: true, result: { status: "administrator" } },
      getChatMemberCount: { ok: true, result: 5000 },
    });
    const r = await verifyChannelAdmin({ ...base, fetchFn });
    expect(r.botVerified).toBe(true);
    expect(r.channelId).toBe(-100123);
    expect(r.channelTitle).toBe("My Channel");
    expect(r.subscriberCount).toBe(5000);
  });

  it("fails closed when requester is not admin", async () => {
    let memberCalls = 0;
    const fetchFn: TelegramApiFetch = async (url) => {
      const method = url.split("/").pop() ?? "";
      if (method === "getChat")
        return {
          json: async () => ({ ok: true, result: { id: -1, title: "C", type: "channel" } }),
        };
      if (method === "getChatMember") {
        memberCalls++;
        return { json: async () => ({ ok: true, result: { status: "member" } }) };
      }
      return { json: async () => ({ ok: false }) };
    };
    const r = await verifyChannelAdmin({ ...base, fetchFn });
    expect(r.botVerified).toBe(false);
    expect(r.reason).toBe("requester_not_channel_admin");
    expect(memberCalls).toBe(1);
  });

  it("fails closed on network error / non-channel / bot not admin", async () => {
    const throwing: TelegramApiFetch = async () => {
      throw new Error("timeout");
    };
    expect((await verifyChannelAdmin({ ...base, fetchFn: throwing })).botVerified).toBe(false);

    const group = fakeFetch({
      getChat: { ok: true, result: { id: -1, title: "G", type: "supergroup" } },
    });
    expect((await verifyChannelAdmin({ ...base, fetchFn: group })).reason).toBe("not_a_channel");

    let calls = 0;
    const botNotAdmin: TelegramApiFetch = async (url) => {
      const method = url.split("/").pop() ?? "";
      if (method === "getChat")
        return {
          json: async () => ({ ok: true, result: { id: -1, title: "C", type: "channel" } }),
        };
      calls++;
      return {
        json: async () => ({
          ok: true,
          result: { status: calls === 1 ? "creator" : "member" },
        }),
      };
    };
    const r = await verifyChannelAdmin({ ...base, fetchFn: botNotAdmin });
    expect(r.botVerified).toBe(false);
    expect(r.reason).toBe("bot_not_channel_admin");
  });
});

describe("sponsorVerificationApiEnabled", () => {
  it("off flag and malformed token disable; valid token enables", () => {
    expect(sponsorVerificationApiEnabled({ BOT_TOKEN: base.botToken })).toBe(true);
    expect(
      sponsorVerificationApiEnabled({ BOT_TOKEN: base.botToken, SPONSOR_VERIFICATION_API: "off" }),
    ).toBe(false);
    expect(sponsorVerificationApiEnabled({ BOT_TOKEN: "test-token" })).toBe(false);
  });
});
