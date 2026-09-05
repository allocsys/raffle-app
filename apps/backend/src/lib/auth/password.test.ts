import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "./password";

describe("hashPassword / verifyPassword", () => {
  it("verifies a correct password against its own hash", async () => {
    const hashed = await hashPassword("correct horse battery staple");
    await expect(verifyPassword("correct horse battery staple", hashed)).resolves.toBe(true);
  });

  it("rejects an incorrect password", async () => {
    const hashed = await hashPassword("correct horse battery staple");
    await expect(verifyPassword("wrong password", hashed)).resolves.toBe(false);
  });

  it("rejects an empty password against a non-empty hash", async () => {
    const hashed = await hashPassword("correct horse battery staple");
    await expect(verifyPassword("", hashed)).resolves.toBe(false);
  });

  it("produces a different salt (and hash) for the same password on repeat calls", async () => {
    const first = await hashPassword("same-password");
    const second = await hashPassword("same-password");
    expect(first.salt).not.toBe(second.salt);
    expect(first.hash).not.toBe(second.hash);
    // both must still independently verify
    await expect(verifyPassword("same-password", first)).resolves.toBe(true);
    await expect(verifyPassword("same-password", second)).resolves.toBe(true);
  });

  it("records the iteration count used, so verify can reproduce it later", async () => {
    const hashed = await hashPassword("anything");
    expect(hashed.iterations).toBeGreaterThan(0);
  });
});
