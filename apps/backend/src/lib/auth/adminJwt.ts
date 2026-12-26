import { sign, verify } from "hono/jwt";

// hono is already a dependency and ships this helper -- no new npm package needed for admin
// sessions (confirmed against apps/backend/package.json: grammy, hono, postgres only).
const SESSION_TTL_SECONDS = 12 * 60 * 60; // 12 hours (audit P0-5; was 7 days in localStorage)

// Must match the literal stub in apps/backend/wrangler.toml's [vars] ADMIN_JWT_SECRET comment.
// If a deploy ever ships with the real `wrangler secret put ADMIN_JWT_SECRET` never having been
// run, this [vars] placeholder is what actually signs/verifies tokens -- silently, since it's a
// valid string as far as hono/jwt is concerned. That would let anyone forge an admin session.
// This guard turns that into a loud startup-time failure instead of a silent vulnerability.
const PLACEHOLDER_SECRET = "REPLACE_WITH_ADMIN_JWT_SECRET";

function assertRealSecret(secret: string): void {
  if (secret === PLACEHOLDER_SECRET) {
    throw new Error(
      "ADMIN_JWT_SECRET is still set to the wrangler.toml placeholder value. Run " +
        "`wrangler secret put ADMIN_JWT_SECRET` with a real random value before deploying.",
    );
  }
}

export interface AdminJwtPayload {
  sub: string; // admins.id
  username: string;
  email: string | null;
  iat: number;
  exp: number;
  // hono/jwt's JWTPayload requires a string index signature (it allows arbitrary extra claims).
  // This doesn't loosen our own field types above -- it only satisfies sign()/verify()'s generic
  // constraint that a payload be an indexable record.
  [key: string]: unknown;
}

export async function issueAdminToken(
  admin: { id: string; username: string; email: string | null },
  secret: string,
): Promise<string> {
  assertRealSecret(secret);
  const now = Math.floor(Date.now() / 1000);
  const payload: AdminJwtPayload = {
    sub: admin.id,
    username: admin.username,
    email: admin.email,
    iat: now,
    exp: now + SESSION_TTL_SECONDS,
  };
  return sign(payload, secret, "HS256");
}

// Returns null on any failure (expired, bad signature, malformed) -- callers don't need to
// distinguish why a token didn't verify, only that it didn't.
export async function verifyAdminToken(token: string, secret: string): Promise<AdminJwtPayload | null> {
  assertRealSecret(secret);
  try {
    const payload = await verify(token, secret, "HS256");
    return payload as unknown as AdminJwtPayload;
  } catch {
    return null;
  }
}
