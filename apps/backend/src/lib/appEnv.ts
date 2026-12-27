// Hono app environment (item 26, hono v5): context variables are declared
// explicitly via the Variables generic. The old `declare module "hono"`
// ContextVariableMap augmentation no longer merges in hono v5 (the
// interface lives in an unexported submodule), so every router/middleware
// uses AppEnv instead of AppEnv.
import type { Env } from "@/lib/env";
import type { DbClient } from "@/lib/db/client";
import type { TelegramWebAppUser } from "@/lib/telegram/initData";
import type { AdminJwtPayload } from "@/lib/auth/adminJwt";
import type { AgentScope } from "@/lib/auth/agentTokens";

/**
 * Who is calling an admin route (migration 0021): a human admin (JWT) or
 * a scoped agent token. Set by requireAdminAuth on every admin request.
 * Agent-reachable handlers must attribute audit rows / updated_by via
 * this principal (lib/audit.ts auditActor), never via `admin.sub` — for
 * an agent, `admin` is only a shape-compatible placeholder whose sub is
 * the token id (not an admins.id, so a missed FK write fails closed).
 */
export type Principal =
  | { type: "admin"; adminId: string; username: string }
  | { type: "agent"; tokenId: string; name: string; scopes: AgentScope[] };

/** Request-context user row (item 14): loaded lazily, memoised per request. */
export interface RequestUserRow {
  telegram_id: string;
  username: string | null;
  first_name: string | null;
  language_code: string | null;
  language: string | null;
  kyc_status: string;
  referral_code: string | null;
  banned_at: Date | null;
}

export interface AppVariables {
  requestId: string;
  errorReported?: boolean;
  db?: DbClient;
  telegramUser: TelegramWebAppUser;
  loadUserRow: () => Promise<RequestUserRow | null>;
  admin: AdminJwtPayload;
  principal?: Principal;
}

export interface AppEnv {
  Bindings: Env;
  Variables: AppVariables;
}
