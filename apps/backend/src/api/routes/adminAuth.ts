import { Hono } from "hono";
import type { Env } from "@/lib/env";
import { createDbClient } from "@/lib/db/client";
import type { AdminRow } from "@/lib/db/types";
import { hashPassword, verifyPassword } from "@/lib/auth/password";
import { issueAdminToken } from "@/lib/auth/adminJwt";
import { requireAdminAuth } from "@/api/middleware/adminAuth";

export const adminAuthRoute = new Hono<{ Bindings: Env }>();

const USERNAME_RE = /^[a-zA-Z0-9_.-]{3,32}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD_LENGTH = 8;

function normalize(value: string): string {
  return value.trim().toLowerCase();
}

function adminToIdentity(admin: AdminRow) {
  return { id: admin.id, username: admin.username, email: admin.email };
}

// GET /admin/auth/status — lets the frontend decide whether to show the first-login "create
// your admin account" screen or the normal sign-in form. No admin account exists anywhere yet
// until this is used once (plan.md next-session note), so this is the gate the frontend checks
// before rendering either form.
adminAuthRoute.get("/status", async (c) => {
  const sql = createDbClient(c.env);
  // NOTE: Hyperdrive caches read-only SELECT queries by default and does not invalidate on writes.
  // Referencing `now()` in the query comment forces Hyperdrive to treat this query as uncacheable.
  // Do not remove as dead code.
  const [row] = await sql<{ count: string }[]>`
    select count(*)::text as count from admins
    -- cache-bust: now()
  `;
  const hasAdmin = Number(row?.count ?? "0") > 0;
  return c.json({ hasAdmin });
});

// POST /admin/auth/setup — creates the FIRST admin account only. Refuses once any admin already
// exists (409), so this can't be reused later to add more admins — that's a separate,
// authenticated "invite another admin" feature for a future session, not this endpoint.
adminAuthRoute.post("/setup", async (c) => {
  const body = await c.req.json().catch(() => null);
  const username = typeof body?.username === "string" ? body.username.trim() : "";
  // Email is optional -- an empty/omitted value is stored as NULL (migrations/0003), not an
  // empty string, so the `unique` constraint on the column never sees two "same" empty emails.
  const emailInput = typeof body?.email === "string" ? normalize(body.email) : "";
  const email: string | null = emailInput === "" ? null : emailInput;
  const password = typeof body?.password === "string" ? body.password : "";

  if (!USERNAME_RE.test(username)) {
    return c.json(
      { error: "invalid_username", message: "Username must be 3-32 characters (letters, numbers, . _ -)." },
      400,
    );
  }
  if (email !== null && !EMAIL_RE.test(email)) {
    return c.json({ error: "invalid_email", message: "Enter a valid email address." }, 400);
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    return c.json(
      { error: "invalid_password", message: `Password must be at least ${MIN_PASSWORD_LENGTH} characters.` },
      400,
    );
  }

  const sql = createDbClient(c.env);

  // Checked up front for a fast, clear error in the common case; the insert's unique
  // constraints are still the real guard against a race between two concurrent setup calls.
  const [existing] = await sql<{ count: string }[]>`select count(*)::text as count from admins`;
  if (Number(existing?.count ?? "0") > 0) {
    return c.json({ error: "admin_already_exists" }, 409);
  }

  const { hash, salt, iterations } = await hashPassword(password);

  let admin: AdminRow | undefined;
  try {
    [admin] = await sql<AdminRow[]>`
      insert into admins (username, email, password_hash, password_salt, password_iterations)
      values (${username}, ${email}, ${hash}, ${salt}, ${iterations})
      returning *
    `;
  } catch {
    // Unique-constraint hit (username or email taken) or a genuine race with another setup
    // call — since this endpoint only ever makes sense pre-first-admin, treat any insert
    // failure here the same way rather than trying to distinguish the cause.
    return c.json({ error: "admin_already_exists" }, 409);
  }

  // `returning *` on a successful single-row insert always yields exactly one row; this only
  // guards the type-checker's inability to know that, not a real expected runtime path.
  if (!admin) {
    return c.json({ error: "admin_already_exists" }, 409);
  }

  const token = await issueAdminToken(admin, c.env.ADMIN_JWT_SECRET);
  return c.json({ token, admin: adminToIdentity(admin) }, 201);
});

// POST /admin/auth/login — `identifier` accepts either username or email in a single combined
// field (design decision, not two separate inputs — see migrations/0002_admin_auth.sql).
adminAuthRoute.post("/login", async (c) => {
  const body = await c.req.json().catch(() => null);
  const identifier = typeof body?.identifier === "string" ? normalize(body.identifier) : "";
  const password = typeof body?.password === "string" ? body.password : "";

  if (!identifier || !password) {
    return c.json({ error: "invalid_credentials" }, 401);
  }

  const sql = createDbClient(c.env);
  const [admin] = await sql<AdminRow[]>`
    select * from admins where lower(username) = ${identifier} or lower(email) = ${identifier}
  `;

  // Same generic error whether the identifier doesn't match anything or the password is wrong —
  // never reveal which one failed (avoids identifier enumeration).
  if (!admin) {
    return c.json({ error: "invalid_credentials" }, 401);
  }

  const ok = await verifyPassword(password, {
    hash: admin.password_hash,
    salt: admin.password_salt,
    iterations: admin.password_iterations,
  });
  if (!ok) {
    return c.json({ error: "invalid_credentials" }, 401);
  }

  await sql`update admins set last_login_at = now() where id = ${admin.id}`;

  const token = await issueAdminToken(admin, c.env.ADMIN_JWT_SECRET);
  return c.json({ token, admin: adminToIdentity(admin) });
});

// GET /admin/auth/me — lets the frontend verify a token it already has (e.g. restored from
// localStorage on page load) is still valid, and re-fetch the identity to render, without
// decoding the JWT client-side itself.
adminAuthRoute.get("/me", requireAdminAuth(), async (c) => {
  const payload = c.var.admin;
  return c.json({ admin: { id: payload.sub, username: payload.username, email: payload.email } });
});
