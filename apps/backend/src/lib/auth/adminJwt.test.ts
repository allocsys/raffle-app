import { describe, expect, it } from "vitest";
import { issueAdminToken, verifyAdminToken } from "./adminJwt";

const REAL_SECRET = "test-only-secret-do-not-use-in-prod";
const ADMIN = { id: "admin_1", username: "alice", email: "alice@example.com" };

describe("issueAdminToken / verifyAdminToken", () => {
  it("issues a token that verifies back to the same claims", async () => {
    const token = await issueAdminToken(ADMIN, REAL_SECRET);
    const payload = await verifyAdminToken(token, REAL_SECRET);
    expect(payload).not.toBeNull();
    expect(payload?.sub).toBe(ADMIN.id);
    expect(payload?.username).toBe(ADMIN.username);
    expect(payload?.email).toBe(ADMIN.email);
  });

  it("returns null (not a throw) for a token verified against the wrong secret", async () => {
    const token = await issueAdminToken(ADMIN, REAL_SECRET);
    await expect(verifyAdminToken(token, "a-different-secret")).resolves.toBeNull();
  });

  it("returns null for a malformed token string", async () => {
    await expect(verifyAdminToken("not.a.jwt", REAL_SECRET)).resolves.toBeNull();
  });

  it("refuses to issue a token when the secret is still the wrangler.toml placeholder", async () => {
    await expect(issueAdminToken(ADMIN, "REPLACE_WITH_ADMIN_JWT_SECRET")).rejects.toThrow(
      /placeholder/i,
    );
  });

  it("issues and verifies a token for an admin with no email on file", async () => {
    const token = await issueAdminToken(
      { id: "admin_2", username: "bob", email: null },
      REAL_SECRET,
    );
    const payload = await verifyAdminToken(token, REAL_SECRET);
    expect(payload?.username).toBe("bob");
    expect(payload?.email).toBeNull();
  });

  it("refuses to verify against the placeholder secret too (not just issue)", async () => {
    // Even if a token somehow existed, verifying against the placeholder must also fail loudly --
    // otherwise a misconfigured deploy would silently accept forged sessions signed with the
    // well-known placeholder string.
    await expect(
      verifyAdminToken("irrelevant.token.value", "REPLACE_WITH_ADMIN_JWT_SECRET"),
    ).rejects.toThrow(/placeholder/i);
  });
});
