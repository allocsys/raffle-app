// Item 29 retention: cutoff math + guardrails (never money/ledger tables,
// bounded batches). SQL behaviour is covered by the Postgres integration
// suite (wave2-group-c.integration.test.ts).
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { RETENTION_DAYS, retentionCutoffs } from "./retention";

describe("retention cutoffs (item 29)", () => {
  it("derives each cutoff from its retention window", () => {
    const now = new Date("2026-12-27T00:00:00.000Z");
    const cutoffs = retentionCutoffs(now);
    for (const key of Object.keys(RETENTION_DAYS) as (keyof typeof RETENTION_DAYS)[]) {
      expect(now.getTime() - cutoffs[key].getTime()).toBe(RETENTION_DAYS[key] * 24 * 60 * 60_000);
    }
    expect(RETENTION_DAYS.auditLog).toBeGreaterThanOrEqual(365);
  });

  it("only deletes from the four operational tables, never money/ledger", () => {
    const source = readFileSync(path.join(__dirname, "retention.ts"), "utf8");
    const deletes = [...source.matchAll(/delete from (\w+)/g)].map((m) => m[1]);
    expect(deletes.sort()).toEqual(
      ["admin_audit_log", "item_views", "notifications", "outbox_events"].sort(),
    );
    for (const money of [
      "wallet_transactions",
      "tickets",
      "draws",
      "wallet_topup_requests",
      "withdrawal_requests",
    ]) {
      expect(source).not.toContain(`delete from ${money}`);
    }
    // Terminal-state guards: pending/failed outbox and unread
    // notifications can never match.
    expect(source).toContain("status = 'sent'");
    expect(source).toContain("read_at is not null");
  });

  it("migration 0017 drops no unique/constraint index and is idempotent", () => {
    const sql = readFileSync(
      path.join(__dirname, "../../migrations/0017_wave2_retention_indexes.sql"),
      "utf8",
    );
    const drops = [...sql.matchAll(/drop index( if exists)? (\w+)/g)];
    expect(drops.length).toBeGreaterThan(0);
    for (const [, ifExists, name] of drops) {
      expect(ifExists, name).toBe(" if exists");
      expect(name).not.toMatch(/uidx|unique|pkey/);
    }
    expect(sql).toContain("outbox_claim_idx");
    expect(sql).toContain("(priority, available_at, created_at, id)");
  });
});
