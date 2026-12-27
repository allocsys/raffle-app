import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { makeTestEnv, request, jsonInit, sessionHeaders, adminHeaders } from "@/test/routeHarness";
import { checkDeadlines } from "@/queues/consumer";

// P5 hardening integration (PG17): escrow race, expiry sweep, public
// sponsor profile, sponsored feed filter, admin pending counts.
// Hermetic fixtures, deleted in afterAll.
const url = process.env.TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;

suite("hub hardening (Postgres integration)", () => {
  const sql = postgres(url as string, { max: 6 });
  const env = makeTestEnv({ DATABASE_URL: url as string, SPONSOR_VERIFICATION_API: "off" });
  const base = 8_700_000_000 + Math.floor(Math.random() * 200_000_000);
  const sponsorUser = base;
  const buyer = base + 1;
  const channel = `hardtest${base % 1_000_000}`;
  let adminId = "";
  let sponsorId = "";
  const campaignIds: string[] = [];
  const itemIds: string[] = [];

  async function asUser(userId: number, path: string, body: unknown, method = "POST") {
    return request(env, path, { ...jsonInit(body, await sessionHeaders(userId, env)), method });
  }
  async function get(userId: number, path: string) {
    return request(env, path, { headers: await sessionHeaders(userId, env) });
  }
  async function makeAwaitingCampaign(title: string, escrowStatus = "awaiting"): Promise<string> {
    const [row] = await sql<{ id: string }[]>`
      insert into campaigns (
        sponsor_id, title, description, prize_value_usd, duration_days, status,
        margin_pct, share_bps, ticket_price_usd, ticket_count, reroll_threshold,
        escrow_status, escrow_expires_at, approved_at
      ) values (
        ${sponsorId}, ${title}, '', 50, 7, 'awaiting_escrow',
        0.30, 5000, 1, 65, 50, ${escrowStatus},
        now() + interval '72 hours', now()
      ) returning id`;
    const id = row?.id as string;
    campaignIds.push(id);
    return id;
  }

  beforeAll(async () => {
    for (const id of [sponsorUser, buyer]) {
      await sql`insert into users (telegram_id, username) values (${id}, ${"hard" + id})
        on conflict (telegram_id) do nothing`;
    }
    const [adminRow] = await sql<{ id: string }[]>`
      insert into admins (username, email, password_hash, password_salt)
      values (${"hard-admin-" + base}, null, 'x', 'y') returning id`;
    adminId = adminRow?.id ?? "";
    const [sponsor] = await sql<{ id: string }[]>`
      insert into sponsors (user_id, channel_username, channel_title, status, verified_at)
      values (${sponsorUser}, ${channel}, 'Hard Test', 'verified', now()) returning id`;
    sponsorId = sponsor?.id ?? "";
    await sql`insert into wallet_transactions (user_id, amount_usd, type, idempotency_key)
      values (${sponsorUser}, 1000, 'topup_manual', ${"hard-seed-" + base})
      on conflict (user_id, idempotency_key) where idempotency_key is not null do nothing`;
  });

  afterAll(async () => {
    await sql`delete from notifications where user_id in ${sql([sponsorUser, buyer])}`;
    await sql`delete from wallet_transactions where user_id in ${sql([sponsorUser, buyer])}`;
    await sql`update campaigns set item_id = null where sponsor_id = ${sponsorId}`;
    await sql`delete from items where sponsor_id = ${sponsorId}`;
    await sql`delete from campaigns where sponsor_id = ${sponsorId}`;
    await sql`delete from sponsors where id = ${sponsorId}`;
    await sql`delete from admin_audit_log where admin_id = ${adminId}`;
    await sql`delete from admins where id = ${adminId}`;
    await sql`delete from users where telegram_id in ${sql([sponsorUser, buyer])}`;
    await sql.end({ timeout: 5 });
  });

  it("concurrent wallet escrow locks exactly once", async () => {
    const campaignId = await makeAwaitingCampaign("Race campaign");
    const [a, b] = await Promise.all([
      asUser(sponsorUser, `/api/sponsor/campaigns/${campaignId}/escrow`, { method: "wallet" }),
      asUser(sponsorUser, `/api/sponsor/campaigns/${campaignId}/escrow`, { method: "wallet" }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const itemId = (a.status === 200 ? a : b).json.itemId as string;
    itemIds.push(itemId);
    const holds = await sql<{ n: string }[]>`
      select count(*) as n from wallet_transactions
      where user_id = ${sponsorUser} and type = 'escrow_hold' and reference_id = ${campaignId}`;
    expect(Number(holds[0]?.n)).toBe(1);
    const items = await sql<{ n: string }[]>`
      select count(*) as n from items where campaign_id = ${campaignId}`;
    expect(Number(items[0]?.n)).toBe(1);
  });

  it("expiry sweep: awaiting expires, receipt-under-review never does, idempotent", async () => {
    const stale = await makeAwaitingCampaign("Stale escrow");
    const underReview = await makeAwaitingCampaign("Receipt escrow", "pending_review");
    await sql`update campaigns set escrow_expires_at = now() - interval '1 hour'
      where id in ${sql([stale, underReview])}`;
    await checkDeadlines(env);
    const rows = await sql<{ id: string; status: string }[]>`
      select id, status from campaigns where id in ${sql([stale, underReview])}`;
    const byId = Object.fromEntries(rows.map((r) => [r.id, r.status]));
    expect(byId[stale]).toBe("expired");
    expect(byId[underReview]).toBe("awaiting_escrow");
    await checkDeadlines(env); // second sweep is a no-op for these rows
    const again = await sql<{ status: string }[]>`
      select status from campaigns where id = ${underReview}`;
    expect(again[0]?.status).toBe("awaiting_escrow");
  });

  it("public sponsor profile, sponsored feed filter, pending counts", async () => {
    const profile = await get(buyer, `/api/sponsors/${channel}`);
    expect(profile.status).toBe(200);
    const sponsor = profile.json.sponsor as Record<string, unknown>;
    expect(sponsor.username).toBe(channel);
    expect(sponsor).not.toHaveProperty("userId");
    expect((await get(buyer, "/api/sponsors/nonexistent_channel_x")).status).toBe(404);

    const feed = await get(buyer, "/api/items?sponsored=1&limit=100");
    expect(feed.status).toBe(200);
    const items = feed.json.items as { sponsor: unknown }[];
    expect(items.length).toBeGreaterThan(0);
    expect(items.every((i) => i.sponsor !== null)).toBe(true);
    const platform = await get(buyer, "/api/items?sponsored=0&limit=100");
    const platformItems = platform.json.items as { sponsor: unknown }[];
    expect(platformItems.every((i) => i.sponsor === null)).toBe(true);
    expect((await get(buyer, "/api/items?sponsored=yes")).status).toBe(400);

    const stats = await request(env, "/api/admin/stats", {
      headers: await adminHeaders(adminId, env),
    });
    expect(stats.status).toBe(200);
    const pending = stats.json.pendingCounts as Record<string, number>;
    expect(pending.escrowReceipts).toBeGreaterThanOrEqual(1);
    expect(pending.sponsors).toBeGreaterThanOrEqual(0);
  });

  it("banned sponsor profile 404s", async () => {
    await sql`update sponsors set status = 'banned' where id = ${sponsorId}`;
    expect((await get(buyer, `/api/sponsors/${channel}`)).status).toBe(404);
    await sql`update sponsors set status = 'verified' where id = ${sponsorId}`;
  });
});
