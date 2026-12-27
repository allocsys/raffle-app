import { afterAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import type { Env } from "@/lib/env";
import { dispatchOutbox, enqueueOutbox, setOutboxProcessor } from "./outbox";
import { TelegramDeliveryError } from "./telegramDelivery";

// Postgres integration tests for the wave-1 queue core (claim/lease SKIP
// LOCKED, dedupe, priority order, lease reaper, 429-no-burn, terminal).
// SKIPPED unless TEST_DATABASE_URL points at a disposable, migrated
// (through 0015) test database. Never point this at production.
const url = process.env.TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const env = {} as Env;
const tag = `wave1-${Math.random().toString(36).slice(2, 10)}`;

suite("outbox queue core (Postgres integration)", () => {
  const sql = postgres(url as string, { max: 6 });

  afterAll(async () => {
    setOutboxProcessor(async () => {});
    await sql`delete from outbox_events where dedupe_key like ${"execute_draw:" + tag + "%"}`;
    await sql.end({ timeout: 5 });
  });

  async function insertJob(
    name: string,
    overrides: { priority?: number; status?: string; claimedMinutesAgo?: number } = {},
  ): Promise<string> {
    const [row] = await sql<{ id: string }[]>`
      insert into outbox_events (type, payload, dedupe_key, priority, status, claimed_at, claim_token)
      values ('execute_draw',
              ${sql.json({ type: "execute_draw", itemId: `${tag}-${name}` })},
              ${`execute_draw:${tag}-${name}`},
              ${overrides.priority ?? 0},
              ${overrides.status ?? "pending"},
              ${overrides.claimedMinutesAgo ? sql`now() - make_interval(mins => ${overrides.claimedMinutesAgo})` : null},
              ${overrides.status === "processing" ? crypto.randomUUID() : null})
      returning id`;
    return row?.id ?? "";
  }

  it("duplicate live enqueue is a no-op (dedupe key)", async () => {
    await sql.begin(async (tx) => {
      await enqueueOutbox(tx, { type: "execute_draw", itemId: `${tag}-dedupe` });
      await enqueueOutbox(tx, { type: "execute_draw", itemId: `${tag}-dedupe` });
    });
    const rows = await sql`
      select id from outbox_events where dedupe_key = ${`execute_draw:${tag}-dedupe`}`;
    expect(rows).toHaveLength(1);
    await sql`delete from outbox_events where dedupe_key = ${`execute_draw:${tag}-dedupe`}`;
  });

  it("concurrent dispatchers claim each job exactly once (SKIP LOCKED)", async () => {
    const names = ["a", "b", "c", "d", "e", "f"];
    for (const name of names) await insertJob(name);
    const seen: string[] = [];
    setOutboxProcessor(async (message) => {
      if (message.type === "execute_draw" && message.itemId.startsWith(tag)) {
        seen.push(message.itemId);
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    });
    await Promise.all([dispatchOutbox(sql, env), dispatchOutbox(sql, env)]);
    expect(seen.sort()).toEqual(names.map((n) => `${tag}-${n}`).sort());
    const rows = await sql<{ status: string }[]>`
      select status from outbox_events where dedupe_key like ${`execute_draw:${tag}-%`}
        and dedupe_key not like ${`%dedupe%`}`;
    expect(rows.every((r) => r.status === "sent")).toBe(true);
  });

  it("claims in priority order and reaps an expired lease", async () => {
    await insertJob("low", { priority: 30 });
    await insertJob("high", { priority: 0 });
    await insertJob("stale", { priority: 10, status: "processing", claimedMinutesAgo: 10 });
    const order: string[] = [];
    setOutboxProcessor(async (message) => {
      if (message.type === "execute_draw" && message.itemId.startsWith(tag)) {
        order.push(message.itemId.replace(`${tag}-`, ""));
      }
    });
    await dispatchOutbox(sql, env, 50, { concurrency: 1 });
    expect(order).toEqual(["high", "stale", "low"]);
  });

  it("429 reschedules without burning an attempt; terminal fails the job", async () => {
    const rateId = await insertJob("rate");
    const terminalId = await insertJob("terminal");
    setOutboxProcessor(async (message) => {
      if (message.type !== "execute_draw") return;
      if (message.itemId === `${tag}-rate`) {
        throw new TelegramDeliveryError({
          kind: "rate_limited",
          status: 429,
          retryAfterSeconds: 120,
          message: "Too Many Requests",
        });
      }
      if (message.itemId === `${tag}-terminal`) {
        throw new TelegramDeliveryError({
          kind: "terminal",
          status: 403,
          retryAfterSeconds: null,
          message: "Forbidden: bot was blocked",
        });
      }
    });
    await dispatchOutbox(sql, env);
    const [rate] = await sql<
      { status: string; attempts: number; due_in: string; last_error: string }[]
    >`
      select status, attempts, extract(epoch from available_at - now()) as due_in, last_error
      from outbox_events where id = ${rateId}`;
    expect(rate?.status).toBe("pending");
    expect(rate?.attempts).toBe(0);
    expect(Number(rate?.due_in)).toBeGreaterThan(60);
    expect(rate?.last_error).toContain("Too Many Requests");
    const [terminal] = await sql<{ status: string; attempts: number }[]>`
      select status, attempts from outbox_events where id = ${terminalId}`;
    expect(terminal?.status).toBe("failed");
    expect(terminal?.attempts).toBe(1);
  });
});
