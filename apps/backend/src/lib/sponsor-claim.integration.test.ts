// The channel owner can move a sponsor profile made with the wrong account.
import { afterAll, describe, expect, it, vi } from "vitest";
import postgres from "postgres";
import { decideChannelMove } from "@/lib/sponsorClaim";
import { makeTestEnv, request, jsonInit, sessionHeaders } from "@/test/routeHarness";

const owners = new Set<number>();
vi.mock("@/lib/sponsorVerify", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sponsorVerify")>()),
  verifyChannelAdmin: async (input: { requesterTelegramId: number }) => ({
    botVerified: true,
    requesterIsOwner: owners.has(input.requesterTelegramId),
    channelId: null,
    channelTitle: null,
    subscriberCount: null,
    avatarFileId: null,
    reason: null,
  }),
}));

const url = process.env.TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;

suite("sponsor channel move (Postgres integration)", () => {
  const sql = postgres(url as string, { max: 2 });
  const env = makeTestEnv({ DATABASE_URL: url as string });
  const base = 8_900_000_000 + Math.floor(Math.random() * 90_000_000);
  const wrong = base;
  const main = base + 1;
  const channel = `move${base % 1_000_000}`;

  async function claim() {
    return request(
      env,
      "/api/sponsor/claim-channel",
      jsonInit({ channel }, await sessionHeaders(main, env)),
    );
  }

  afterAll(async () => {
    await sql`delete from campaigns where sponsor_id in
      (select id from sponsors where user_id in (${wrong}, ${main}))`;
    await sql`delete from sponsors where user_id in (${wrong}, ${main})`;
    await sql.end();
  });

  it("moves only after the holding account approves", async () => {
    await sql`insert into users (telegram_id) values (${wrong}), (${main})`;
    const [sponsor] = await sql<{ id: string }[]>`
      insert into sponsors (user_id, channel_username, status, verified_at)
      values (${wrong}, ${channel}, 'verified', now()) returning id`;
    const [campaign] = await sql<{ id: string }[]>`
      insert into campaigns (sponsor_id, title, prize_value_usd, duration_days, status)
      values (${sponsor!.id}, 'Prize', 10, 3, 'awaiting_escrow') returning id`;
    const holder = async () => {
      const [row] = await sql<{ user_id: string }[]>`
        select user_id from sponsors where id = ${sponsor!.id}`;
      return Number(row!.user_id);
    };
    const pending = async () => {
      const [row] = await sql<{ id: string }[]>`
        select id from sponsor_claim_requests
        where sponsor_id = ${sponsor!.id} and status = 'pending'`;
      return row!.id;
    };
    const decide = (requestId: string, userId: number, approve: boolean) =>
      decideChannelMove(sql, env, { requestId, userId, approve });

    expect((await claim()).json.error).toBe("channel_not_owner");
    owners.add(main);
    expect((await claim()).json.error).toBe("channel_move_blocked");
    await sql`update campaigns set status = 'cancelled' where id = ${campaign!.id}`;

    expect((await claim()).status).toBe(202);
    expect(await holder()).toBe(wrong);
    const first = await pending();
    expect(await decide(first, main, true)).toBe("gone"); // requester cannot self-approve
    expect(await decide(first, wrong, false)).toBe("declined");
    expect(await decide(first, wrong, true)).toBe("gone");
    expect(await holder()).toBe(wrong);

    expect((await claim()).status).toBe(202);
    const second = await pending();
    owners.delete(main);
    expect(await decide(second, wrong, true)).toBe("blocked");
    owners.add(main);
    expect(await decide(second, wrong, true)).toBe("approved");
    expect(await holder()).toBe(main);
  });
});
