import { describe, expect, it } from "vitest";
import { generateDrawSeed, selectWinningTicket, sha256Hex } from "./fairness";

describe("fairness", () => {
  it("seed is 64 hex chars and unique", () => {
    const a = generateDrawSeed();
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(generateDrawSeed()).not.toBe(a);
  });
  it("sha256 known vector", async () => {
    await expect(sha256Hex("abc")).resolves.toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });
  it("winner in range and deterministic", async () => {
    const w = await selectWinningTicket("seed", "item", 10);
    expect(w).toBeGreaterThanOrEqual(1);
    expect(w).toBeLessThanOrEqual(10);
    await expect(selectWinningTicket("seed", "item", 10)).resolves.toBe(w);
    await expect(selectWinningTicket("seed", "item", 1)).resolves.toBe(1);
  });
  it("rejects invalid count", async () => {
    await expect(selectWinningTicket("s", "i", 0)).rejects.toThrow();
    await expect(selectWinningTicket("s", "i", 1.5)).rejects.toThrow();
  });
});
