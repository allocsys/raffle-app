import { sign, verify } from "hono/jwt";

// hono is already a dependency and ships this helper -- no new npm package needed for admin
// sessions (confirmed against apps/backend/package.json: grammy, hono, postgres only).
const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days

export interface AdminJwtPayload {
  sub: string; // admins.id
  username: string;
  email: string;
  iat: number;
  exp: number;
  // hono/jwt's JWTPayload requires a string index signature (it allows arbitrary extra claims).
  // This doesn't loosen our own field types above -- it only satisfies sign()/verify()'s generic
  // constraint that a payload be an indexable record.
  [key: string]: unknown;
}

export async function issueAdminToken(
  admin: { id: string; username: string; email: string },
  secret: string,
): Promise<string> {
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
  try {
    const payload = await verify(token, secret, "HS256");
    return payload as unknown as AdminJwtPayload;
  } catch {
    return null;
  }
}
