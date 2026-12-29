import { describe, expect, it, vi } from "vitest";
import { BACKUP_FORMAT, createBackup, restoreBackup, RestoreError } from "./backup";

describe("backup", () => {
  it("creates backup skipping transient tables", async () => {
    const rows = [
      [{ filename: "0001.sql" }],
      [{ tablename: "users" }, { tablename: "schema_migrations" }],
      [{ row: '{"id":1}' }],
    ];
    let i = 0;
    const tx = Object.assign(
      vi.fn(async (a: unknown) => (Array.isArray(a) ? (rows[i++] ?? []) : a)),
      { unsafe: vi.fn() },
    ) as never as ((s: TemplateStringsArray, ...v: unknown[]) => Promise<unknown>) & {
      (name: string): string;
    };
    const sql = {
      begin: async (_o: string, fn: (t: unknown) => unknown) => fn(tx),
    } as never;
    const out = JSON.parse(await createBackup(sql));
    expect(out.format).toBe(BACKUP_FORMAT);
    expect(out.migrations).toEqual(["0001.sql"]);
    expect(out.tables.users).toEqual(['{"id":1}']);
    expect(out.tables.schema_migrations).toBeUndefined();
  });
  it("rejects bad restore file", async () => {
    await expect(restoreBackup({} as never, Buffer.from("nope"))).rejects.toBeInstanceOf(
      RestoreError,
    );
    await expect(
      restoreBackup({} as never, Buffer.from(JSON.stringify({ format: "x" }))),
    ).rejects.toBeInstanceOf(RestoreError);
  });
});
