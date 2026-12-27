import { notificationText } from "@/lib/i18n";
import { Hono } from "hono";
import type { Env } from "@/lib/env";
import type { AppEnv } from "@/lib/appEnv";
import { db } from "@/lib/db/client";
import type { KycSubmissionRow, WalletTopupRequestRow, WithdrawalRequestRow } from "@/lib/db/types";
import { kycColumns, topupColumns, withdrawalColumns } from "@/lib/db/columns";
import { requireAdminAuth } from "@/api/middleware/adminAuth";
import { boundedString, isUuid } from "@/lib/http";
import { parseSchemaBody, parseStrictQueryInt, type Schema } from "@/lib/schema";
import { cursorTimestamp, isCursorTimestamp, pageResult, parsePageParams } from "@/lib/pagination";
import { roundUsd } from "@/lib/economics";
import { applyTopupConfirmation } from "@/lib/payments/confirmation";
import {
  canTransitionTopup,
  canTransitionWithdrawal,
  MAX_TOPUP_USD,
} from "@/lib/payments/validation";
import {
  MAX_USD_CENTS,
  parseDecimalRate,
  parseRialAmount,
  quoteRialTopup,
} from "@/lib/payments/rial";
import { writeAdminAudit } from "@/lib/audit";
import { dispatchOutboxSoon, enqueueNotification } from "@/lib/outbox";
import { getAdminStatsCached, getAdminStatsTimeseriesCached } from "@/lib/adminStats";

// Sub-routers so the same handlers mount at BOTH /admin/queues/<x> (existing admin app)
// and /api/admin/<x> (Beta contract). See src/index.ts.
export const topupsQueueRoute = new Hono<AppEnv>();
export const withdrawalsQueueRoute = new Hono<AppEnv>();
export const kycQueueRoute = new Hono<AppEnv>();
export const adminStatsRoute = new Hono<AppEnv>();

// Item 23: admin queues are cursor-paginated (oldest first, (created_at,
// id) keyset with microsecond cursor timestamps). Invalid status/limit
// are 400s -- no silent fallback to pending/50/clamp (item 16). Default
// page (50, pending) and response rows are unchanged; nextCursor is
// additive.
function parseQueueQuery(
  query: (k: string) => string | undefined,
  allowedStatuses: string[],
): { status: string; limit: number; cursor: unknown[] | null } | { error: string } {
  const rawStatus = query("status");
  const status = rawStatus === undefined || rawStatus === "" ? "pending" : rawStatus;
  if (!allowedStatuses.includes(status)) return { error: "invalid_status" };
  const page = parsePageParams(query, 50, 200);
  if (!page) return { error: "invalid_pagination" };
  const k = page.cursor;
  if (k && !(k.length === 2 && isCursorTimestamp(k[0]) && isUuid(k[1] as string))) {
    return { error: "invalid_cursor" };
  }
  return { status, limit: page.limit, cursor: k };
}
// Item 16: review bodies are schema-validated. Empty body / {} means
// "approve with defaults" (existing contract); MALFORMED JSON is a 400
// invalid_json, never an approve-with-defaults. Unknown fields and
// coerced amounts ("10", true) are 400s. note/reason are both accepted.
const NOTE_SCHEMA: Schema = {
  note: { type: "string", nullable: true, error: "invalid_note" },
  reason: { type: "string", nullable: true, error: "invalid_note" },
};
export const TOPUP_APPROVE_SCHEMA: Schema = {
  ...NOTE_SCHEMA,
  amountUsd: { type: "number", nullable: true, error: "invalid_amount" },
  amountRial: { type: "rial", nullable: true, error: "invalid_amount_rial" },
  amountToman: { type: "toman", nullable: true, error: "invalid_amount_toman" },
};
// Withdrawal approve/reject: amount fields are accepted (Beta may echo the
// review amounts) but never move money -- the hold was fixed at request.
const WITHDRAWAL_REVIEW_SCHEMA: Schema = { ...TOPUP_APPROVE_SCHEMA };

export async function reviewBody(
  c: { req: { text: () => Promise<string> } },
  schema: Schema = NOTE_SCHEMA,
) {
  const parsed = await parseSchemaBody(c.req, schema, { allowEmpty: true });
  if (!parsed.ok) {
    return {
      body: {} as Record<string, unknown>,
      note: null,
      noteInvalid: false,
      error: parsed.error,
      field: parsed.field,
    };
  }
  const body = parsed.body;
  const rawNote = body.note ?? body.reason;
  const note =
    rawNote === undefined || rawNote === null || rawNote === ""
      ? null
      : boundedString(rawNote, 500);
  return {
    body,
    note,
    noteInvalid: Boolean(rawNote) && !note,
    error: null as string | null,
    field: undefined as string | undefined,
  };
}

// ---------- Manual top-up queue ----------
topupsQueueRoute.get("/", requireAdminAuth(), async (c) => {
  const q = parseQueueQuery(
    (k) => c.req.query(k),
    ["pending", "confirmed", "rejected", "expired", "failed"],
  );
  if ("error" in q) return c.json({ error: q.error }, 400);
  const sql = db(c);
  const rows = await sql<
    (WalletTopupRequestRow & {
      username: string | null;
      first_name: string | null;
      cursor_ts: string;
    })[]
  >`
    select ${topupColumns(sql, "t")}, u.username, u.first_name,
           to_char(t.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_ts
    from wallet_topup_requests t join users u on u.telegram_id = t.user_id
    where t.status = ${q.status}
      -- Unpaid TON quotes need no review.
      and not (t.method = 'ton' and t.status = 'pending')
      ${q.cursor ? sql`and (t.created_at, t.id) > (${q.cursor[0] as string}::timestamptz, ${q.cursor[1] as string}::uuid)` : sql``}
    order by t.created_at asc, t.id asc limit ${q.limit + 1}
  `;
  const { page: pageRows, nextCursor } = pageResult(rows, q.limit, (r) => [
    cursorTimestamp(r, r.created_at),
    r.id,
  ]);
  return c.json({
    nextCursor,
    topups: pageRows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      username: r.username,
      firstName: r.first_name,
      method: r.method,
      manualMethod: r.manual_method,
      status: r.status,
      currency: r.currency ?? "USD",
      amountRial: r.amount_rial ? Number(r.amount_rial) : null,
      amountToman: r.amount_rial ? Number(r.amount_rial) / 10 : null,
      lockedRateTomanPerUsd: r.locked_rate_toman_per_usd
        ? Number(r.locked_rate_toman_per_usd)
        : null,
      amountUsd: r.amount_usd ? Number(r.amount_usd) : null,
      requestedAmount: r.requested_amount ? Number(r.requested_amount) : null,
      quotedAmountUsd: r.quoted_amount_usd ? Number(r.quoted_amount_usd) : null,
      reference: r.reference_note,
      receiptReference: r.reference_note,
      receiptUrl: r.receipt_url,
      reviewNote: r.review_note,
      createdAt: new Date(r.created_at).getTime(),
    })),
  });
});

// POST /admin/queues/topups/:id/approve { amountUsd?, note? } — amount defaults to the
// user-claimed amount; admin may correct it to what actually arrived. Exactly-once credit.
// Rial rows: { amountRial?|amountToman?, note? } — admin may correct the rial amount;
// USD is recalculated with the SAME locked rate (floor cent), never the current rate.
// {amountRial, amountUsd} is accepted with amountUsd ignored/recalculated;
// amountUsd alone on a rial row is rejected (400) so the rate can't go fluid.
topupsQueueRoute.post("/:id/approve", requireAdminAuth(), async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "invalid_id" }, 400);
  const {
    body,
    note,
    noteInvalid,
    error: bodyError,
    field,
  } = await reviewBody(c, TOPUP_APPROVE_SCHEMA);
  if (bodyError) return c.json({ error: bodyError, field }, 400);
  if (noteInvalid) return c.json({ error: "invalid_note" }, 400);
  const sql = db(c);
  const [req] = await sql<WalletTopupRequestRow[]>`
    select ${topupColumns(sql)} from wallet_topup_requests where id = ${id}
  `;
  if (!req) return c.json({ error: "not_found" }, 404);
  if (!canTransitionTopup(req.status, "confirmed")) {
    return c.json({ error: "not_pending", status: req.status }, 409);
  }
  if (req.method === "stars") {
    return c.json({ error: "stars_topups_confirm_via_telegram" }, 409);
  }
  if (req.method === "ton") {
    return c.json({ error: "ton_topups_confirm_on_chain" }, 409);
  }
  const hasRialCorrection =
    (body.amountRial !== undefined && body.amountRial !== null) ||
    (body.amountToman !== undefined && body.amountToman !== null);
  if (req.currency === "IRR") {
    // Beta contract: { amountRial, amountUsd } is accepted; amountUsd is
    // IGNORED and USD is recalculated from amountRial at the locked rate.
    // amountUsd WITHOUT a rial correction is still rejected, so the rate
    // can never be made fluid by editing the USD figure alone.
    if (body.amountUsd !== undefined && body.amountUsd !== null) {
      if (!hasRialCorrection) {
        return c.json({ error: "rial_amount_correction_required" }, 400);
      }
      if (typeof body.amountUsd !== "number" || body.amountUsd < 0) {
        return c.json({ error: "invalid_amount" }, 400);
      }
    }
    let correctedAmountRial: bigint | null = null;
    if (hasRialCorrection) {
      const parsed = parseRialAmount(body);
      if (!parsed.ok) return c.json({ error: parsed.error }, 400);
      correctedAmountRial = parsed.amountRial;
    }
    const rate = parseDecimalRate(req.locked_rate_toman_per_usd ?? "");
    const effectiveRial = correctedAmountRial ?? (req.amount_rial ? BigInt(req.amount_rial) : null);
    if (!rate || effectiveRial === null) {
      return c.json({ error: "invalid_rial_request" }, 409);
    }
    const quote = quoteRialTopup(effectiveRial, rate);
    if (quote.usdCents <= 0n) return c.json({ error: "quoted_amount_too_small" }, 400);
    if (quote.usdCents > MAX_USD_CENTS) return c.json({ error: "invalid_amount" }, 400);
    const applied = await applyTopupConfirmation(sql, {
      requestId: id,
      amountUsd: quote.usd,
      reviewedBy: c.var.admin.sub,
      reviewNote: note,
      correctedAmountRial,
      onApplied: (tx) =>
        writeAdminAudit(tx, {
          adminId: c.var.admin.sub,
          action: "topup.approve",
          entityType: "wallet_topup_request",
          entityId: id,
          metadata: {
            amountUsd: quote.usd,
            currency: "IRR",
            amountRial: Number(effectiveRial),
            lockedRateTomanPerUsd: quote.lockedRateTomanPerUsd,
            quotedAmountUsd: quote.usd,
            corrected: correctedAmountRial !== null,
            userId: req.user_id,
          },
        }),
    });
    if (!applied) return c.json({ error: "not_pending" }, 409);
    dispatchOutboxSoon(sql, c.env);
    return c.json({
      ok: true,
      status: "confirmed",
      amountUsd: quote.usd,
      currency: "IRR",
      amountRial: Number(effectiveRial),
      amountToman: quote.amountToman,
      lockedRateTomanPerUsd: quote.lockedRateTomanPerUsd,
      quotedAmountUsd: quote.usd,
    });
  }
  if (hasRialCorrection) return c.json({ error: "invalid_amount_correction" }, 400);
  const amountUsd =
    body.amountUsd === undefined || body.amountUsd === null
      ? Number(req.requested_amount ?? 0)
      : (body.amountUsd as number);
  if (!Number.isFinite(amountUsd) || amountUsd <= 0 || amountUsd > MAX_TOPUP_USD) {
    return c.json({ error: "invalid_amount" }, 400);
  }
  const applied = await applyTopupConfirmation(sql, {
    requestId: id,
    amountUsd: roundUsd(amountUsd),
    reviewedBy: c.var.admin.sub,
    reviewNote: note,
    onApplied: (tx) =>
      writeAdminAudit(tx, {
        adminId: c.var.admin.sub,
        action: "topup.approve",
        entityType: "wallet_topup_request",
        entityId: id,
        metadata: { amountUsd: roundUsd(amountUsd), userId: req.user_id },
      }),
  });
  if (!applied) return c.json({ error: "not_pending" }, 409);
  dispatchOutboxSoon(sql, c.env);
  return c.json({ ok: true, status: "confirmed", amountUsd: roundUsd(amountUsd), currency: "USD" });
});

topupsQueueRoute.post("/:id/reject", requireAdminAuth(), async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "invalid_id" }, 400);
  const { note, noteInvalid, error: bodyError, field } = await reviewBody(c);
  if (bodyError) return c.json({ error: bodyError, field }, 400);
  if (noteInvalid) return c.json({ error: "invalid_note" }, 400);
  const sql = db(c);
  const result = await sql.begin(async (tx) => {
    const [req] = await tx<WalletTopupRequestRow[]>`
      select ${topupColumns(tx)} from wallet_topup_requests where id = ${id} for update
    `;
    if (!req) return { error: "not_found" as const, status: 404 as const };
    if (!canTransitionTopup(req.status, "rejected")) {
      return { error: "not_pending" as const, status: 409 as const };
    }
    await tx`
      update wallet_topup_requests
      set status = 'rejected', reviewed_by = ${c.var.admin.sub}, reviewed_at = now(), review_note = ${note}
      where id = ${id}
    `;
    await writeAdminAudit(tx, {
      adminId: c.var.admin.sub,
      action: "topup.reject",
      entityType: "wallet_topup_request",
      entityId: id,
      metadata: { userId: req.user_id },
    });
    await enqueueNotification(tx, {
      userId: req.user_id,
      type: "topup_rejected",
      text: notificationText("topup_rejected", { note }),
      metadata: { topupRequestId: id },
    });
    return { ok: true as const };
  });
  if ("error" in result) return c.json({ error: result.error }, result.status);
  dispatchOutboxSoon(sql, c.env);
  return c.json({ ok: true, status: "rejected" });
});

// ---------- Withdrawal queue ----------
withdrawalsQueueRoute.get("/", requireAdminAuth(), async (c) => {
  const q = parseQueueQuery((k) => c.req.query(k), ["pending", "paid", "rejected", "cancelled"]);
  if ("error" in q) return c.json({ error: q.error }, 400);
  const sql = db(c);
  const rows = await sql<
    (WithdrawalRequestRow & {
      username: string | null;
      first_name: string | null;
      cursor_ts: string;
    })[]
  >`
    select ${withdrawalColumns(sql, "w")}, u.username, u.first_name,
           to_char(w.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_ts
    from withdrawal_requests w join users u on u.telegram_id = w.user_id
    where w.status = ${q.status}
      ${q.cursor ? sql`and (w.created_at, w.id) > (${q.cursor[0] as string}::timestamptz, ${q.cursor[1] as string}::uuid)` : sql``}
    order by w.created_at asc, w.id asc limit ${q.limit + 1}
  `;
  const { page: pageRows, nextCursor } = pageResult(rows, q.limit, (r) => [
    cursorTimestamp(r, r.created_at),
    r.id,
  ]);
  return c.json({
    nextCursor,
    withdrawals: pageRows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      username: r.username,
      firstName: r.first_name,
      amountUsd: Number(r.amount_usd),
      currency: r.currency ?? "USD",
      amountRial: r.amount_rial ? Number(r.amount_rial) : null,
      amountToman: r.amount_rial ? Number(r.amount_rial) / 10 : null,
      lockedRateTomanPerUsd: r.locked_rate_toman_per_usd
        ? Number(r.locked_rate_toman_per_usd)
        : null,
      usdHeld: r.usd_held ? Number(r.usd_held) : Number(r.amount_usd),
      method: r.method,
      destination: r.destination,
      note: r.note,
      status: r.status,
      reviewNote: r.review_note,
      createdAt: new Date(r.created_at).getTime(),
    })),
  });
});

// Mark paid: funds were already held (debited) at request time; no ledger movement here.
withdrawalsQueueRoute.post("/:id/approve", requireAdminAuth(), async (c) => {
  return transitionWithdrawal(c, "paid");
});
withdrawalsQueueRoute.post("/:id/reject", requireAdminAuth(), async (c) => {
  return transitionWithdrawal(c, "rejected");
});

async function transitionWithdrawal(
  c: {
    req: { param: (k: string) => string; text: () => Promise<string> };
    env: Env;
    var: { admin: { sub: string } };
    json: (body: unknown, status?: number) => Response;
  },
  to: "paid" | "rejected",
) {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "invalid_id" }, 400);
  const {
    note,
    noteInvalid,
    error: bodyError,
    field,
  } = await reviewBody(c, WITHDRAWAL_REVIEW_SCHEMA);
  if (bodyError) return c.json({ error: bodyError, field }, 400);
  if (noteInvalid) return c.json({ error: "invalid_note" }, 400);
  const sql = db(c);
  const result = await sql.begin(async (tx) => {
    const [req] = await tx<WithdrawalRequestRow[]>`
      select ${withdrawalColumns(tx)} from withdrawal_requests where id = ${id} for update
    `;
    if (!req) return { error: "not_found" as const, status: 404 as const };
    if (!canTransitionWithdrawal(req.status, to)) {
      return { error: "not_pending" as const, status: 409 as const };
    }
    await tx`
      update withdrawal_requests
      set status = ${to}, reviewed_by = ${c.var.admin.sub}, reviewed_at = now(), review_note = ${note}
      where id = ${id}
    `;
    const rialMeta = {
      currency: req.currency ?? "USD",
      amountRial: req.amount_rial ? Number(req.amount_rial) : null,
      lockedRateTomanPerUsd: req.locked_rate_toman_per_usd
        ? Number(req.locked_rate_toman_per_usd)
        : null,
      usdHeld: req.usd_held ? Number(req.usd_held) : Number(req.amount_usd),
    };
    if (to === "rejected") {
      // Exactly-one refund of the exact USD hold (ledger unique index on
      // type+reference). For rial rows amount_usd IS the locked-rate hold.
      await tx`
        insert into wallet_transactions (user_id, amount_usd, type, reference_id, metadata)
        values (${req.user_id}, ${req.amount_usd}, 'withdrawal_refund', ${req.id},
                ${tx.json({ withdrawalId: req.id, ...rialMeta })})
        on conflict (user_id, type, reference_id) where reference_id is not null
          and type in ('topup_crypto','topup_stars','topup_irr','topup_manual','refund','payout',
                       'referral_bonus','first_charge_bonus','withdrawal_hold','withdrawal_refund',
                       'escrow_hold','escrow_release','escrow_payout','sponsor_share','listing_fee')
        do nothing
      `;
    }
    await writeAdminAudit(tx, {
      adminId: c.var.admin.sub,
      action: to === "paid" ? "withdrawal.paid" : "withdrawal.reject",
      entityType: "withdrawal_request",
      entityId: id,
      metadata: { amountUsd: Number(req.amount_usd), ...rialMeta, userId: req.user_id },
    });
    await enqueueNotification(tx, {
      userId: req.user_id,
      type: to === "paid" ? "withdrawal_paid" : "withdrawal_rejected",
      text:
        req.currency === "IRR"
          ? to === "paid"
            ? notificationText("withdrawal_paid_rial", { amountRial: String(req.amount_rial) })
            : notificationText("withdrawal_rejected_rial", {
                amountUsd: Number(req.amount_usd),
                note,
              })
          : to === "paid"
            ? notificationText("withdrawal_paid", { amountUsd: Number(req.amount_usd) })
            : notificationText("withdrawal_rejected", {
                amountUsd: Number(req.amount_usd),
                note,
              }),
      metadata: { withdrawalId: id, ...rialMeta },
    });
    return { ok: true as const, req };
  });
  if ("error" in result) return c.json({ error: result.error }, result.status);
  dispatchOutboxSoon(sql, c.env);
  const r = result.req;
  return c.json({
    ok: true,
    status: to,
    currency: r.currency ?? "USD",
    amountRial: r.amount_rial ? Number(r.amount_rial) : null,
    amountToman: r.amount_rial ? Number(r.amount_rial) / 10 : null,
    lockedRateTomanPerUsd: r.locked_rate_toman_per_usd ? Number(r.locked_rate_toman_per_usd) : null,
    usdHeld: r.usd_held ? Number(r.usd_held) : Number(r.amount_usd),
    amountUsd: Number(r.amount_usd),
  });
}

// ---------- KYC queue ----------
kycQueueRoute.get("/", requireAdminAuth(), async (c) => {
  const q = parseQueueQuery((k) => c.req.query(k), ["pending", "approved", "rejected"]);
  if ("error" in q) return c.json({ error: q.error }, 400);
  const sql = db(c);
  const rows = await sql<(KycSubmissionRow & { username: string | null; cursor_ts: string })[]>`
    select ${kycColumns(sql, "k")}, u.username,
           to_char(k.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_ts
    from kyc_submissions k join users u on u.telegram_id = k.user_id
    where k.status = ${q.status}
      ${q.cursor ? sql`and (k.created_at, k.id) > (${q.cursor[0] as string}::timestamptz, ${q.cursor[1] as string}::uuid)` : sql``}
    order by k.created_at asc, k.id asc limit ${q.limit + 1}
  `;
  const { page: pageRows, nextCursor } = pageResult(rows, q.limit, (r) => [
    cursorTimestamp(r, r.created_at),
    r.id,
  ]);
  return c.json({
    nextCursor,
    submissions: pageRows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      username: r.username,
      fullName: r.full_name,
      dateOfBirth: r.date_of_birth ? new Date(r.date_of_birth).toISOString().slice(0, 10) : null,
      idType: r.document_type,
      documentType: r.document_type,
      documentUrl: r.document_url,
      documentReference: r.document_reference,
      documentFileName: r.document_file_name,
      documentSha256: r.document_sha256,
      note: r.note,
      status: r.status,
      reviewNote: r.review_note,
      createdAt: new Date(r.created_at).getTime(),
    })),
  });
});

kycQueueRoute.post("/:id/approve", requireAdminAuth(), async (c) => transitionKyc(c, "approved"));
kycQueueRoute.post("/:id/reject", requireAdminAuth(), async (c) => transitionKyc(c, "rejected"));

async function transitionKyc(
  c: {
    req: { param: (k: string) => string; text: () => Promise<string> };
    env: Env;
    var: { admin: { sub: string } };
    json: (body: unknown, status?: number) => Response;
  },
  to: "approved" | "rejected",
) {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "invalid_id" }, 400);
  const { note, noteInvalid, error: bodyError, field } = await reviewBody(c);
  if (bodyError) return c.json({ error: bodyError, field }, 400);
  if (noteInvalid) return c.json({ error: "invalid_note" }, 400);
  const sql = db(c);
  const result = await sql.begin(async (tx) => {
    const [req] = await tx<KycSubmissionRow[]>`
      select ${kycColumns(tx)} from kyc_submissions where id = ${id} for update
    `;
    if (!req) return { error: "not_found" as const, status: 404 as const };
    if (req.status !== "pending") return { error: "not_pending" as const, status: 409 as const };
    await tx`
      update kyc_submissions
      set status = ${to}, reviewed_by = ${c.var.admin.sub}, reviewed_at = now(), review_note = ${note}
      where id = ${id}
    `;
    await tx`
      update users set kyc_status = ${to === "approved" ? "verified" : "rejected"}
      where telegram_id = ${req.user_id}
    `;
    await writeAdminAudit(tx, {
      adminId: c.var.admin.sub,
      action: to === "approved" ? "kyc.approve" : "kyc.reject",
      entityType: "kyc_submission",
      entityId: id,
      metadata: { userId: req.user_id },
    });
    await enqueueNotification(tx, {
      userId: req.user_id,
      type: to === "approved" ? "kyc_approved" : "kyc_rejected",
      text:
        to === "approved"
          ? notificationText("kyc_approved", {})
          : notificationText("kyc_rejected", { note }),
      metadata: { kycSubmissionId: id },
    });
    return { ok: true as const };
  });
  if ("error" in result) return c.json({ error: result.error }, result.status);
  dispatchOutboxSoon(sql, c.env);
  return c.json({ ok: true, status: to });
}

// ---------- Real admin stats (replaces hardcoded mock Overview metrics) ----------
// Single-pass aggregates behind a 45s TTL cache (item 12, lib/adminStats.ts).
adminStatsRoute.get("/", requireAdminAuth(), async (c) => {
  const sql = db(c);
  // Pending queue counts are operational, never cached (45s stats cache
  // would hide a just-submitted escrow receipt from the admin badge).
  const [stats, pending] = await Promise.all([
    getAdminStatsCached(sql),
    sql<
      {
        sponsors: string;
        campaigns: string;
        escrow_receipts: string;
        topups: string;
        withdrawals: string;
        kyc: string;
      }[]
    >`
      select
        (select count(*) from sponsors where status = 'pending') as sponsors,
        (select count(*) from campaigns where status = 'pending_review') as campaigns,
        (select count(*) from campaigns
          where status = 'awaiting_escrow' and escrow_status = 'pending_review')
          as escrow_receipts,
        (select count(*) from wallet_topup_requests
          where status = 'pending' and method <> 'ton') as topups,
        (select count(*) from withdrawal_requests where status = 'pending') as withdrawals,
        (select count(*) from kyc_submissions where status = 'pending') as kyc
    `,
  ]);
  const p = pending[0];
  return c.json({
    stats,
    pendingCounts: {
      sponsors: Number(p?.sponsors ?? 0),
      campaigns: Number(p?.campaigns ?? 0),
      escrowReceipts: Number(p?.escrow_receipts ?? 0),
      topups: Number(p?.topups ?? 0),
      withdrawals: Number(p?.withdrawals ?? 0),
      kyc: Number(p?.kyc ?? 0),
    },
  });
});

// Recent admin audit log entries.
adminStatsRoute.get("/audit-log", requireAdminAuth(), async (c) => {
  const page = parsePageParams((k) => c.req.query(k), 50, 200);
  if (!page) return c.json({ error: "invalid_pagination" }, 400);
  const k = page.cursor;
  if (k && !(k.length === 2 && isCursorTimestamp(k[0]) && isUuid(k[1] as string))) {
    return c.json({ error: "invalid_cursor" }, 400);
  }
  const sql = db(c);
  const rows = await sql<
    {
      id: string;
      action: string;
      entity_type: string;
      entity_id: string | null;
      metadata: unknown;
      created_at: Date;
      username: string | null;
      actor_type: string | null;
      actor_id: string | null;
      actor_name: string | null;
      cursor_ts: string;
    }[]
  >`
    select a.id, a.action, a.entity_type, a.entity_id, a.metadata, a.created_at, ad.username,
           a.actor_type, a.actor_id, a.actor_name,
           to_char(a.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_ts
    from admin_audit_log a left join admins ad on ad.id = a.admin_id
    ${k ? sql`where (a.created_at, a.id) < (${k[0] as string}::timestamptz, ${k[1] as string}::uuid)` : sql``}
    order by a.created_at desc, a.id desc limit ${page.limit + 1}
  `;
  const { page: pageRows, nextCursor } = pageResult(rows, page.limit, (r) => [
    cursorTimestamp(r, r.created_at),
    r.id,
  ]);
  return c.json({
    nextCursor,
    entries: pageRows.map((r) => ({
      id: r.id,
      adminUsername: r.username,
      actorType: r.actor_type,
      actorId: r.actor_id,
      actorName: r.actor_name,
      action: r.action,
      entityType: r.entity_type,
      entityId: r.entity_id,
      metadata: r.metadata,
      createdAt: new Date(r.created_at).getTime(),
    })),
  });
});

/**
 * GET /api/admin/stats/timeseries?days=30 (1-365, default 30)
 * Daily UTC buckets, oldest first, zero-filled:
 * { days, series: [{ date, newUsers, itemsCreated, ticketsSold, ticketSalesUsd,
 *   topupsUsd, payoutsUsd, refundsUsd, withdrawalsPaidUsd, drawsCompleted }] }
 */
adminStatsRoute.get("/timeseries", requireAdminAuth(), async (c) => {
  const days = parseStrictQueryInt(c.req.query("days"), { fallback: 30, min: 1, max: 365 });
  if (days === null) {
    return c.json({ error: "invalid_days" }, 400);
  }
  const sql = db(c);
  return c.json({ days, series: await getAdminStatsTimeseriesCached(sql, days) });
});
