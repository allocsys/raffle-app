// A sponsor application only claims a channel once ownership is proven.
import { afterAll, describe, expect, it, vi } from "vitest";
import postgres from "postgres";
import { makeTestEnv, request, jsonInit, sessionHeaders } from "@/test/routeHarness";

const proven = new Set<number>();
vi.mock("@/lib/sponsorVerify", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sponsorVerify")>()),
  verifyChannelAdmin: async (input: { requesterTelegramId: number }) => {
    const ok = proven.has(input.requesterTelegramId);
    return {
      botVerified: ok,
      channelId: null,
      channelTitle: null,
      subscriberCount: null,
      avatarFileId: null,
      reason: ok ? null : "requester_not_channel_admin",
    };
  },
}));

const url = process.env.TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;

suite("sponsor channel proof (Postgres integration)", () => {
  const sql = postgres(url as string, { max: 2 });
  const env = makeTestEnv({ DATABASE_URL: url as string });
  const base = 8_700_000_000 + Math.floor(Math.random() * 200_000_000);
  const squatter = base;
  const owner = base + 1;
  const channel = `proof${base % 1_000_000}`;

  async function apply(userId: number) {
    return request(
      env,
      "/api/sponsor/apply",
      jsonInit({ channel }, await sessionHeaders(userId, env)),
    );
  }

  afterAll(async () => {
    await sql`delete from sponsors where user_id in (${squatter}, ${owner})`;
    await sql`delete from users where telegram_id in (${squatter}, ${owner})`;
    await sql.end();
  });

  it("refuses unproven applications and lets the proven owner replace a legacy squat", async () => {
    await sql`insert into users (telegram_id) values (${squatter}), (${owner})`;

    const refused = await apply(squatter);
    expect(refused.status).toBe(403);
    expect(refused.json.error).toBe("channel_proof_required");
    expect(await sql`select 1 from sponsors where user_id = ${squatter}`).toHaveLength(0);

    // A row left over from before proof was required.
    await sql`insert into sponsors (user_id, channel_username, status)
      values (${squatter}, ${channel}, 'pending')`;
    proven.add(owner);
    expect((await apply(owner)).status).toBe(201);
    const [old] = await sql<
      { status: string }[]
    >`select status from sponsors where user_id = ${squatter}`;
    expect(old?.status).toBe("rejected");

    proven.add(squatter);
    const late = await apply(squatter);
    expect(late.status).toBe(409);
    expect(late.json.error).toBe("channel_already_claimed");
  });
});
