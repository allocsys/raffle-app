import { Hono } from "hono";
import type { Env } from "@/lib/env";
import { createDbClient } from "@/lib/db/client";
import type { KycSubmissionRow } from "@/lib/db/types";
import { requireAuth } from "@/api/middleware/auth";
import { boundedString, isHttpsUrl, parseJsonBody } from "@/lib/http";
import { sha256Hex } from "@/lib/draw/fairness";

export const kycRoute = new Hono<{ Bindings: Env }>();

// Optional manual KYC: submit -> admin approve/reject. It does NOT block buying or any
// other wallet action (product rule); it only maintains users.kyc_status.
//
// RETENTION DECISION: a submitted documentDataUrl is hashed (SHA-256) and its metadata
// (file name / reference) stored; the raw document bytes are NEVER written to the DB.
// Admins verify identity from documentReference / out-of-band process. If document
// retention is ever required, use dedicated encrypted object storage, not Postgres.

function toResponse(row: KycSubmissionRow) {
  return {
    id: row.id,
    fullName: row.full_name,
    dateOfBirth: row.date_of_birth
      ? new Date(row.date_of_birth).toISOString().slice(0, 10)
      : null,
    idType: row.document_type,
    documentType: row.document_type,
    documentUrl: row.document_url,
    documentReference: row.document_reference,
    documentFileName: row.document_file_name,
    documentSha256: row.document_sha256,
    status: row.status,
    reviewNote: row.review_note,
    createdAt: new Date(row.created_at).getTime(),
    reviewedAt: row.reviewed_at ? new Date(row.reviewed_at).getTime() : null,
  };
}

kycRoute.get("/", requireAuth("read"), async (c) => {
  const sql = createDbClient(c.env);
  const [user] = await sql<{ kyc_status: string }[]>`
    select kyc_status from users where telegram_id = ${c.var.telegramUser.id}
    -- cache-bust: now()
  `;
  const [latest] = await sql<KycSubmissionRow[]>`
    select * from kyc_submissions where user_id = ${c.var.telegramUser.id}
    order by created_at desc limit 1
    -- cache-bust: now()
  `;
  return c.json({
    kycStatus: user?.kyc_status ?? "none",
    latestSubmission: latest ? toResponse(latest) : null,
  });
});

// POST /api/kyc { dateOfBirth, idType, documentReference?, documentFileName?,
//                 documentDataUrl?, fullName?, documentUrl?, note? }
kycRoute.post("/", requireAuth("write"), async (c) => {
  const body = await parseJsonBody<Record<string, unknown>>(c.req);
  if (!body) return c.json({ error: "invalid_json" }, 400);

  const fullName =
    body.fullName === undefined || body.fullName === null || body.fullName === ""
      ? null
      : boundedString(body.fullName, 200);
  if (body.fullName && !fullName) return c.json({ error: "invalid_full_name" }, 400);

  const idType = boundedString(body.idType ?? body.documentType, 50);
  if (!idType) return c.json({ error: "id_type_required" }, 400);

  let dateOfBirth: string | null = null;
  if (body.dateOfBirth !== undefined && body.dateOfBirth !== null && body.dateOfBirth !== "") {
    if (typeof body.dateOfBirth !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(body.dateOfBirth)) {
      return c.json({ error: "invalid_date_of_birth" }, 400);
    }
    const dob = new Date(`${body.dateOfBirth}T00:00:00Z`);
    const ageYears = (Date.now() - dob.getTime()) / (365.25 * 24 * 3600 * 1000);
    if (Number.isNaN(dob.getTime()) || ageYears < 0 || ageYears > 120) {
      return c.json({ error: "invalid_date_of_birth" }, 400);
    }
    dateOfBirth = body.dateOfBirth;
  }

  const documentReference =
    body.documentReference === undefined || body.documentReference === null || body.documentReference === ""
      ? null
      : boundedString(body.documentReference, 200);
  if (body.documentReference && !documentReference) {
    return c.json({ error: "invalid_document_reference" }, 400);
  }
  const documentFileName =
    body.documentFileName === undefined || body.documentFileName === null || body.documentFileName === ""
      ? null
      : boundedString(body.documentFileName, 255);
  if (body.documentFileName && !documentFileName) {
    return c.json({ error: "invalid_document_file_name" }, 400);
  }

  // Hash only; raw bytes are discarded after this request.
  let documentSha256: string | null = null;
  if (body.documentDataUrl !== undefined && body.documentDataUrl !== null && body.documentDataUrl !== "") {
    if (typeof body.documentDataUrl !== "string" || body.documentDataUrl.length > 2_000_000) {
      return c.json({ error: "invalid_document_data_url" }, 400);
    }
    documentSha256 = await sha256Hex(body.documentDataUrl);
  }

  let documentUrl: string | null = null;
  if (body.documentUrl !== undefined && body.documentUrl !== null && body.documentUrl !== "") {
    if (typeof body.documentUrl !== "string" || !isHttpsUrl(body.documentUrl)) {
      return c.json({ error: "invalid_document_url" }, 400);
    }
    documentUrl = body.documentUrl;
  }
  const note =
    body.note === undefined || body.note === null || body.note === ""
      ? null
      : boundedString(body.note, 500);
  if (body.note && !note) return c.json({ error: "invalid_note" }, 400);

  const sql = createDbClient(c.env);
  const row = await sql.begin(async (tx) => {
    await tx`select telegram_id from users where telegram_id = ${c.var.telegramUser.id} for update`;
    const [pending] = await tx<{ id: string }[]>`
      select id from kyc_submissions
      where user_id = ${c.var.telegramUser.id} and status = 'pending' limit 1
    `;
    if (pending) return null;
    const [inserted] = await tx<KycSubmissionRow[]>`
      insert into kyc_submissions
        (user_id, full_name, date_of_birth, document_type, document_url,
         document_reference, document_file_name, document_sha256, note)
      values (${c.var.telegramUser.id}, ${fullName}, ${dateOfBirth}, ${idType}, ${documentUrl},
              ${documentReference}, ${documentFileName}, ${documentSha256}, ${note})
      returning *
    `;
    await tx`
      update users set kyc_status = 'pending'
      where telegram_id = ${c.var.telegramUser.id} and kyc_status <> 'verified'
    `;
    return inserted ?? null;
  });
  if (!row) return c.json({ error: "kyc_already_pending" }, 409);
  return c.json({ submission: toResponse(row), kycStatus: "pending" }, 201);
});
