import { createHash, timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import type { AppEnv } from "@/lib/appEnv";
import { db } from "@/lib/db/client";
import type { AdminRow } from "@/lib/db/types";
import { adminColumns } from "@/lib/db/columns";
import { hashPassword, verifyPassword } from "@/lib/auth/password";
import { issueAdminToken } from "@/lib/auth/adminJwt";
import { requireAdminAuth } from "@/api/middleware/adminAuth";
import { LOGIN_LIMIT, SETUP_LIMIT, adminStatusLimiter } from "@/lib/auth/rateLimit";
import { rateLimit } from "@/api/middleware/rateLimit";
import { parseSchemaBody } from "@/lib/schema";
import { writeAdminAudit } from "@/lib/audit";

export const adminAuthRoute = new Hono<AppEnv>();

const USERNAME_RE = /^[a-zA-Z0-9_.-]{3,32}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD_LENGTH = 12; // audit P0-5 (was 8). PBKDF2 iterations stay at the
// Workers Web Crypto ceiling of 100k (lib/auth/password.ts); MFA remains future work.

function secretMatches(given: unknown, expected: string): boolean {
  if (typeof given !== "string") return false;
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(given), digest(expected));
}

function normalize(value: string): string {
  return value.trim().toLowerCase();
}
function adminToIdentity(admin: AdminRow) {
  return { id: admin.id, username: admin.username, email: admin.email };
}

adminAuthRoute.get(
  "/status",
  rateLimit({ scope: "admin-status", limiter: adminStatusLimiter, key: "ip" }),
  async (c) => {
    const sql = db(c);
    const [row] = await sql<{ count: string }[]>`
    select count(*)::text as count from admins
  `;
    return c.json({
      hasAdmin: Number(row?.count ?? "0") > 0,
      requiresSetupSecret: Boolean(c.env.ADMIN_SETUP_SECRET),
    });
  },
);

// POST /admin/auth/setup — FIRST admin only. The admin_setup_lock singleton row is
// claimed in the same transaction as the insert, so concurrent setup requests with
// different identities cannot both become admins (audit P0-5 race). Rate-limited
// per trusted-proxy IP, persisted (item 6; see lib/auth/rateLimit.ts) so a
// redeploy does not reset the budget. 429 {error:"rate_limited",
// retryAfterSeconds} + Retry-After header.
adminAuthRoute.post(
  "/setup",
  rateLimit({ scope: "admin-setup", persisted: SETUP_LIMIT, key: "ip" }),
  async (c) => {
    const parsedBody = await parseSchemaBody(c.req, {
      username: { type: "string", error: "invalid_username" },
      email: { type: "string", nullable: true, error: "invalid_email" },
      password: { type: "string", error: "invalid_password" },
      setupSecret: { type: "string", nullable: true, error: "invalid_setup_secret" },
    });
    if (!parsedBody.ok) return c.json({ error: parsedBody.error, field: parsedBody.field }, 400);
    const body = parsedBody.body;
    const expectedSecret = c.env.ADMIN_SETUP_SECRET;
    if (expectedSecret && !secretMatches(body.setupSecret, expectedSecret)) {
      return c.json({ error: "invalid_setup_secret", message: "Wrong setup secret." }, 403);
    }
    const username = typeof body.username === "string" ? body.username.trim() : "";
    const emailInput = typeof body.email === "string" ? normalize(body.email) : "";
    const email: string | null = emailInput === "" ? null : emailInput;
    const password = typeof body.password === "string" ? body.password : "";

    if (!USERNAME_RE.test(username)) {
      return c.json(
        {
          error: "invalid_username",
          message: "Username must be 3-32 characters (letters, numbers, . _ -).",
        },
        400,
      );
    }
    if (email !== null && (email.length > 254 || !EMAIL_RE.test(email))) {
      return c.json({ error: "invalid_email", message: "Enter a valid email address." }, 400);
    }
    if (password.length < MIN_PASSWORD_LENGTH || password.length > 256) {
      return c.json(
        {
          error: "invalid_password",
          message: `Password must be ${MIN_PASSWORD_LENGTH}-256 characters.`,
        },
        400,
      );
    }

    const { hash, salt, iterations } = await hashPassword(password);
    const sql = db(c);
    let admin: AdminRow | null;
    try {
      admin = await sql.begin(async (tx) => {
        const claimed = await tx`
        insert into admin_setup_lock (id) values (true)
        on conflict (id) do nothing
        returning id
      `;
        if (claimed.length === 0) return null; // someone already claimed first-admin
        const [existing] = await tx<
          { count: string }[]
        >`select count(*)::text as count from admins`;
        if (Number(existing?.count ?? "0") > 0) return null;
        const [created] = await tx<AdminRow[]>`
        insert into admins (username, email, password_hash, password_salt, password_iterations)
        values (${username}, ${email}, ${hash}, ${salt}, ${iterations})
        returning ${adminColumns(tx)}
      `;
        if (!created) return null;
        await tx`update admin_setup_lock set admin_id = ${created.id} where id = true`;
        await writeAdminAudit(tx, {
          adminId: created.id,
          action: "admin.setup",
          entityType: "admin",
          entityId: created.id,
          metadata: { username },
        });
        return created;
      });
    } catch {
      return c.json({ error: "admin_already_exists" }, 409);
    }
    if (!admin) return c.json({ error: "admin_already_exists" }, 409);

    const token = await issueAdminToken(admin, c.env.ADMIN_JWT_SECRET);
    return c.json({ token, admin: adminToIdentity(admin) }, 201);
  },
);

// POST /admin/auth/login — identifier is username or email. Rate-limited per
// trusted-proxy IP, persisted (item 6). Disabled admins cannot log in.
adminAuthRoute.post(
  "/login",
  rateLimit({ scope: "admin-login", persisted: LOGIN_LIMIT, key: "ip" }),
  async (c) => {
    const parsedBody = await parseSchemaBody(c.req, {
      identifier: { type: "string", error: "invalid_credentials" },
      username: { type: "string", error: "invalid_credentials" },
      email: { type: "string", error: "invalid_credentials" },
      password: { type: "string", error: "invalid_credentials" },
    });
    if (!parsedBody.ok) return c.json({ error: parsedBody.error, field: parsedBody.field }, 400);
    const body = parsedBody.body;
    const rawIdentifier = body.identifier ?? body.username ?? body.email;
    const identifier = typeof rawIdentifier === "string" ? normalize(rawIdentifier) : "";
    const password = typeof body.password === "string" ? body.password : "";
    if (!identifier || !password || identifier.length > 254 || password.length > 256) {
      return c.json({ error: "invalid_credentials" }, 401);
    }

    const sql = db(c);
    const [admin] = await sql<AdminRow[]>`
    select ${adminColumns(sql)} from admins where lower(username) = ${identifier} or lower(email) = ${identifier}
  `;
    if (!admin || !admin.is_enabled) return c.json({ error: "invalid_credentials" }, 401);

    const ok = await verifyPassword(password, {
      hash: admin.password_hash,
      salt: admin.password_salt,
      iterations: admin.password_iterations,
    });
    if (!ok) return c.json({ error: "invalid_credentials" }, 401);

    await sql.begin(async (tx) => {
      await tx`update admins set last_login_at = now() where id = ${admin.id}`;
      await writeAdminAudit(tx, {
        adminId: admin.id,
        action: "admin.login",
        entityType: "admin",
        entityId: admin.id,
      });
    });

    const token = await issueAdminToken(admin, c.env.ADMIN_JWT_SECRET);
    return c.json({ token, admin: adminToIdentity(admin) });
  },
);

adminAuthRoute.get("/me", requireAdminAuth(), async (c) => {
  const payload = c.var.admin;
  return c.json({ admin: { id: payload.sub, username: payload.username, email: payload.email } });
});
