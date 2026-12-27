// Route-level test harness (item 17): one place that builds a test Env,
// mints session/admin auth headers, and calls the real Hono app through
// app.request() -- no HTTP server, no mocking of route internals. Unit
// route tests use an unreachable DATABASE_URL and only exercise paths
// that resolve before any query (auth, validation, envelope, health);
// integration tests pass a real TEST_DATABASE_URL env instead.
import { app } from "@/index";
import type { Env } from "@/lib/env";
import { issueSessionToken } from "@/lib/auth/session";
import { issueAdminToken } from "@/lib/auth/adminJwt";

export const TEST_BOT_TOKEN = "123456789:" + "A".repeat(35);
export const TEST_ADMIN_SECRET = "test-admin-secret-at-least-32-chars";
export const TEST_INTERNAL_TOKEN = "test-internal-token-123456";

export function makeTestEnv(overrides: Partial<Env> = {}): Env {
  return {
    DATABASE_URL: "postgres://test:test@127.0.0.1:1/test",
    BOT_TOKEN: TEST_BOT_TOKEN,
    ADMIN_JWT_SECRET: TEST_ADMIN_SECRET,
    TELEGRAM_WEBHOOK_SECRET: "test-webhook-secret-123456",
    INTERNAL_HEALTH_TOKEN: TEST_INTERNAL_TOKEN,
    MINIAPP_ORIGIN: "https://app.example.com",
    ADMIN_ORIGIN: "https://app.example.com",
    ...overrides,
  };
}

export interface RouteResponse<T = Record<string, unknown>> {
  status: number;
  headers: Headers;
  json: T;
  text: string;
}

export async function request<T = Record<string, unknown>>(
  env: Env,
  path: string,
  init: RequestInit = {},
): Promise<RouteResponse<T>> {
  const res = await app.request(path, init, env);
  const text = await res.text();
  let json = {} as T;
  try {
    json = JSON.parse(text) as T;
  } catch {
    // Non-JSON (e.g. /healthz plain text): json stays {}, text carries it.
  }
  return { status: res.status, headers: res.headers, json, text };
}

export function jsonInit(body: unknown, headers: Record<string, string> = {}): RequestInit {
  return {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  };
}

/** Authorization header for a Mini App user (session-token path). */
export async function sessionHeaders(
  telegramId: number,
  env: Env = makeTestEnv(),
): Promise<Record<string, string>> {
  const { token } = await issueSessionToken({ id: telegramId, first_name: "Test" }, env.BOT_TOKEN);
  return { Authorization: `Bearer ${token}` };
}

/** Authorization header for an admin (JWT path; DB enabled-check applies). */
export async function adminHeaders(
  adminId: string,
  env: Env = makeTestEnv(),
): Promise<Record<string, string>> {
  const token = await issueAdminToken(
    { id: adminId, username: "test-admin", email: null },
    env.ADMIN_JWT_SECRET,
  );
  return { Authorization: `Bearer ${token}` };
}
