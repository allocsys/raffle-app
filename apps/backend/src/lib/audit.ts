import type postgres from "postgres";
import type { Principal } from "@/lib/appEnv";

type Sql = postgres.Sql | postgres.TransactionSql;

/**
 * Audit attribution for the calling principal (migration 0021). Human
 * admins keep admin_id + actor_type='admin'; agent tokens write
 * admin_id=null with actor_type='agent', actor_id=token id,
 * actor_name=token name — never impersonating the minting admin.
 * Spread into writeAdminAudit input:
 * `{ ...auditActor(c.var.principal), action, ... }`
 * (adminId is part of the spread; do not also pass adminId).
 */
export function auditActor(principal: Principal | undefined): {
  adminId: string | null;
  actorType: "admin" | "agent" | "system";
  actorId: string | null;
  actorName: string | null;
} {
  if (principal?.type === "agent") {
    return {
      adminId: null,
      actorType: "agent",
      actorId: principal.tokenId,
      actorName: principal.name,
    };
  }
  if (principal?.type === "admin") {
    return {
      adminId: principal.adminId,
      actorType: "admin",
      actorId: principal.adminId,
      actorName: principal.username,
    };
  }
  return { adminId: null, actorType: "system", actorId: null, actorName: null };
}

/** admins.id for FK columns like platform_settings.updated_by: null for agents. */
export function actorAdminId(principal: Principal | undefined): string | null {
  return principal?.type === "admin" ? principal.adminId : null;
}

/** One admin_audit_log row per admin mutation, written in the same transaction. */
export async function writeAdminAudit(
  sql: Sql,
  input: {
    adminId: string | null;
    actorType?: "admin" | "agent" | "system" | null;
    actorId?: string | null;
    actorName?: string | null;
    action: string;
    entityType: string;
    entityId?: string | null;
    metadata?: Record<string, unknown>;
  },
): Promise<void> {
  await sql`
    insert into admin_audit_log
      (admin_id, actor_type, actor_id, actor_name, action, entity_type, entity_id, metadata)
    values (${input.adminId}, ${input.actorType ?? null}, ${input.actorId ?? null},
            ${input.actorName ?? null}, ${input.action}, ${input.entityType},
            ${input.entityId ?? null},
            ${sql.json(JSON.parse(JSON.stringify(input.metadata ?? {})))})
  `;
}
