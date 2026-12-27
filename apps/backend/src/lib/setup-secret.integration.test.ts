import { describe, expect, it } from "vitest";
import { jsonInit, makeTestEnv, request } from "@/test/routeHarness";

// The setup route's persisted rate limit needs a database.
const url = process.env.TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const env = makeTestEnv({
  ADMIN_SETUP_SECRET: "setup-secret-for-tests",
  ...(url ? { DATABASE_URL: url } : {}),
});
const account = { username: "first-admin", email: null, password: "long-enough-password" };

suite("first-admin setup secret (Postgres integration)", () => {
  it("refuses a missing secret", async () => {
    const res = await request(env, "/api/admin/auth/setup", jsonInit(account));
    expect(res.status).toBe(403);
    expect(res.json.error).toBe("invalid_setup_secret");
  });

  it("refuses a wrong secret", async () => {
    const res = await request(
      env,
      "/api/admin/auth/setup",
      jsonInit({ ...account, setupSecret: "nope" }),
    );
    expect(res.status).toBe(403);
  });
});
