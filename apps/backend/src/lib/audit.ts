import type postgres from "postgres";

type Sql = postgres.Sql | postgres.TransactionSql;

/** One admin_audit_log row per admin mutation, written in the same transaction. */
export async function writeAdminAudit(
  sql: Sql,
  input: {
    adminId: string | null;
    action: string;
    entityType: string;
    entityId?: string | null;
    metadata?: Record<string, unknown>;
  },
): Promise<void> {
  await sql`
    insert into admin_audit_log (admin_id, action, entity_type, entity_id, metadata)
    values (${input.adminId}, ${input.action}, ${input.entityType}, ${input.entityId ?? null},
            ${sql.json(JSON.parse(JSON.stringify(input.metadata ?? {})))})
  `;
}
