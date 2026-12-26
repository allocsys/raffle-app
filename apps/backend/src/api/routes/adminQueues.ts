import { Hono } from "hono";
import type { Env } from "@/lib/env";
import { createDbClient } from "@/lib/db/client";
import type { KycSubmissionRow, WalletTopupRequestRow, WithdrawalRequestRow } from "@/lib/db/types";
import { requireAdminAuth } from "@/api/middleware/adminAuth";
import { boundedString, isUuid, parseJsonBody } from "@/lib/http";
import { roundUsd } from "@/lib/economics";
import { applyTopupConfirmation } from "@/lib/payments/confirmation";
import { canTransitionTopup, canTransitionWithdrawal, MAX_TOPUP_USD } from "@/lib/payments/validation";
import {
  MAX_USD_CENTS,
  parseDecimalRate,
  parseRialAmount,
  quoteRialTopup,
} from "@/lib/payments/rial";
import { writeAdminAudit } from "@/lib/audit";
import { dispatchOutbox, enqueueNotification } from "@/lib/outbox";

// Sub-routers so the same handlers mount at BOTH /admin/queues/<x> (existing admin app)
// and /api/admin/<x> (Beta contract). See src/index.ts.
export const topupsQueueRoute = new Hono<{ Bindings: Env }>();
export const withdrawalsQueueRoute = new Hono<{ Bindings: Env }>();
export const kycQueueRoute = new Hono<{ Bindings: Env }>();
export const adminStatsRoute = new Hono<{ Bindings: Env }>();

function statusFilter(raw: string | undefined, allowed: string[]): string {
  return raw && allowed.includes(raw) ? raw : "pending";
}
function limitFilter(raw: string | undefined): number {
  const parsed = parseInt(raw ?? "", 10);
  return Number.isNaN(parsed) || parsed <= 0 ? 50 : Math.min(parsed, 200);
}
async function reviewBody(c: { req: { json: () => Promise<unknown> } }) {
  const body = (await parseJsonBody<Record<string, unknown>>(c.req)) ?? {};
  const rawNote = body.note ?? body.reason;
  const note =
    rawNote === undefined || rawNote === null || rawNote === ""
      ? null
      : boundedString(rawNote, 500);
  return { body, note, noteInvalid: Boolean(rawNote) && !note };
}

// ---------- Manual top-up queue ----------
topupsQueueRoute.get("/", requireAdminAuth(), async (c) => {
  const status = statusFilter(c.req.query("status"), ["pending", "confirmed", "rejected", "expired", "failed"]);
  const sql = createDbClient(c.env);
  const rows = await sql<(WalletTopupRequestRow & { username: string | null; first_name: string | null })[]>`
    select t.*, u.username, u.first_name
    from wallet_topup_requests t join users u on u.telegram_id = t.user_id
    where t.status = ${status}
    order by t.created_at asc limit ${limitFilter(c.req.query("limit"))}
    -- cache-bust: now()
  `;
  return c.json({
    topups: rows.map((r) => ({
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
// An amountUsd correction on a rial row is rejected (400) so the rate can't go fluid.
topupsQueueRoute.post("/:id/approve", requireAdminAuth(), async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "invalid_id" }, 400);
  const { body, note, noteInvalid } = await reviewBody(c);
  if (noteInvalid) return c.json({ error: "invalid_note" }, 400);
  const sql = createDbClient(c.env);
  const [req] = await sql<WalletTopupRequestRow[]>`
    select * from wallet_topup_requests where id = ${id}
    -- cache-bust: now()
  `;
  if (!req) return c.json({ error: "not_found" }, 404);
  if (!canTransitionTopup(req.status, "confirmed")) {
    return c.json({ error: "not_pending", status: req.status }, 409);
  }
  if (req.method === "stars") {
    return c.json({ error: "stars_topups_confirm_via_telegram" }, 409);
  }
  const hasRialCorrection =
    (body.amountRial !== undefined && body.amountRial !== null) ||
    (body.amountToman !== undefined && body.amountToman !== null);
  if (req.currency === "IRR") {
    if (body.amountUsd !== undefined && body.amountUsd !== null) {
      return c.json({ error: "rial_amount_correction_required" }, 400);
    }
    let correctedAmountRial: bigint | null = null;
    if (hasRialCorrection) {
      const parsed = parseRialAmount(body);
      if (!parsed.ok) return c.json({ error: parsed.error }, 400);
      correctedAmountRial = parsed.amountRial;
    }
    const rate = parseDecimalRate(req.locked_rate_toman_per_usd ?? "");
    const effectiveRial =
      correctedAmountRial ?? (req.amount_rial ? BigInt(req.amount_rial) : null);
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
    });
    if (!applied) return c.json({ error: "not_pending" }, 409);
    await sql.begin(async (tx) => {
      await writeAdminAudit(tx, {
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
      });
    });
    await dispatchOutbox(sql, c.env).catch((err) => console.error("outbox dispatch", err));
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
    body.amountUsd === undefined ? Number(req.requested_amount ?? 0) : Number(body.amountUsd);
  if (!Number.isFinite(amountUsd) || amountUsd <= 0 || amountUsd > MAX_TOPUP_USD) {
    return c.json({ error: "invalid_amount" }, 400);
  }
  const applied = await applyTopupConfirmation(sql, {
    requestId: id,
    amountUsd: roundUsd(amountUsd),
    reviewedBy: c.var.admin.sub,
    reviewNote: note,
  });
  if (!applied) return c.json({ error: "not_pending" }, 409);
  await sql.begin(async (tx) => {
    await writeAdminAudit(tx, {
      adminId: c.var.admin.sub,
      action: "topup.approve",
      entityType: "wallet_topup_request",
      entityId: id,
      metadata: { amountUsd: roundUsd(amountUsd), userId: req.user_id },
    });
  });
  await dispatchOutbox(sql, c.env).catch((err) => console.error("outbox dispatch", err));
  return c.json({ ok: true, status: "confirmed", amountUsd: roundUsd(amountUsd), currency: "USD" });
});

topupsQueueRoute.post("/:id/reject", requireAdminAuth(), async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "invalid_id" }, 400);
  const { note, noteInvalid } = await reviewBody(c);
  if (noteInvalid) return c.json({ error: "invalid_note" }, 400);
  const sql = createDbClient(c.env);
  const result = await sql.begin(async (tx) => {
    const [req] = await tx<WalletTopupRequestRow[]>`
      select * from wallet_topup_requests where id = ${id} for update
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
      title: "Top-up not approved",
      body: note ? `Your manual top-up was not approved: ${note}` : "Your manual top-up was not approved.",
      metadata: { topupRequestId: id },
    });
    return { ok: true as const };
  });
  if ("error" in result) return c.json({ error: result.error }, result.status);
  await dispatchOutbox(sql, c.env).catch((err) => console.error("outbox dispatch", err));
  return c.json({ ok: true, status: "rejected" });
});

// ---------- Withdrawal queue ----------
withdrawalsQueueRoute.get("/", requireAdminAuth(), async (c) => {
  const status = statusFilter(c.req.query("status"), ["pending", "paid", "rejected", "cancelled"]);
  const sql = createDbClient(c.env);
  const rows = await sql<(WithdrawalRequestRow & { username: string | null; first_name: string | null })[]>`
    select w.*, u.username, u.first_name
    from withdrawal_requests w join users u on u.telegram_id = w.user_id
    where w.status = ${status}
    order by w.created_at asc limit ${limitFilter(c.req.query("limit"))}
    -- cache-bust: now()
  `;
  return c.json({
    withdrawals: rows.map((r) => ({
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
    req: { param: (k: string) => string; json: () => Promise<unknown> };
    env: Env;
    var: { admin: { sub: string } };
    json: (body: unknown, status?: number) => Response;
  },
  to: "paid" | "rejected",
) {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "invalid_id" }, 400);
  const { note, noteInvalid } = await reviewBody(c);
  if (noteInvalid) return c.json({ error: "invalid_note" }, 400);
  const sql = createDbClient(c.env);
  const result = await sql.begin(async (tx) => {
    const [req] = await tx<WithdrawalRequestRow[]>`
      select * from withdrawal_requests where id = ${id} for update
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
                       'referral_bonus','first_charge_bonus','withdrawal_hold','withdrawal_refund')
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
      title: to === "paid" ? "Withdrawal paid" : "Withdrawal rejected",
      body:
        req.currency === "IRR"
          ? to === "paid"
            ? `Your ${req.amount_rial} rial withdrawal has been paid.`
            : `Your rial withdrawal was rejected and $${Number(req.amount_usd).toFixed(2)} was returned to your wallet.${note ? ` ${note}` : ""}`
          : to === "paid"
            ? `Your $${Number(req.amount_usd).toFixed(2)} withdrawal has been paid.`
            : `Your withdrawal was rejected and $${Number(req.amount_usd).toFixed(2)} was returned to your wallet.${note ? ` ${note}` : ""}`,
      metadata: { withdrawalId: id, ...rialMeta },
    });
    return { ok: true as const, req };
  });
  if ("error" in result) return c.json({ error: result.error }, result.status);
  await dispatchOutbox(sql, c.env).catch((err) => console.error("outbox dispatch", err));
  const r = result.req;
  return c.json({
    ok: true,
    status: to,
    currency: r.currency ?? "USD",
    amountRial: r.amount_rial ? Number(r.amount_rial) : null,
    amountToman: r.amount_rial ? Number(r.amount_rial) / 10 : null,
    lockedRateTomanPerUsd: r.locked_rate_toman_per_usd
      ? Number(r.locked_rate_toman_per_usd)
      : null,
    usdHeld: r.usd_held ? Number(r.usd_held) : Number(r.amount_usd),
    amountUsd: Number(r.amount_usd),
  });
}

// ---------- KYC queue ----------
kycQueueRoute.get("/", requireAdminAuth(), async (c) => {
  const status = statusFilter(c.req.query("status"), ["pending", "approved", "rejected"]);
  const sql = createDbClient(c.env);
  const rows = await sql<(KycSubmissionRow & { username: string | null })[]>`
    select k.*, u.username
    from kyc_submissions k join users u on u.telegram_id = k.user_id
    where k.status = ${status}
    order by k.created_at asc limit ${limitFilter(c.req.query("limit"))}
    -- cache-bust: now()
  `;
  return c.json({
    submissions: rows.map((r) => ({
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
    req: { param: (k: string) => string; json: () => Promise<unknown> };
    env: Env;
    var: { admin: { sub: string } };
    json: (body: unknown, status?: number) => Response;
  },
  to: "approved" | "rejected",
) {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "invalid_id" }, 400);
  const { note, noteInvalid } = await reviewBody(c);
  if (noteInvalid) return c.json({ error: "invalid_note" }, 400);
  const sql = createDbClient(c.env);
  const result = await sql.begin(async (tx) => {
    const [req] = await tx<KycSubmissionRow[]>`
      select * from kyc_submissions where id = ${id} for update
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
      title: to === "approved" ? "KYC verified" : "KYC not approved",
      body:
        to === "approved"
          ? "Your identity verification was approved."
          : `Your identity verification was not approved.${note ? ` ${note}` : ""}`,
      metadata: { kycSubmissionId: id },
    });
    return { ok: true as const };
  });
  if ("error" in result) return c.json({ error: result.error }, result.status);
  await dispatchOutbox(sql, c.env).catch((err) => console.error("outbox dispatch", err));
  return c.json({ ok: true, status: to });
}

// ---------- Real admin stats (replaces hardcoded mock Overview metrics) ----------
adminStatsRoute.get("/", requireAdminAuth(), async (c) => {
  const sql = createDbClient(c.env);
  const [row] = await sql<Record<string, string>[]>`
    select
      (select count(*) from users) as total_users,
      (select count(*) from items where status = 'open') as open_items,
      (select count(*) from items) as total_items,
      (select coalesce(sum(tickets_sold), 0) from items) as tickets_sold,
      (select coalesce(sum(amount_usd), 0) from wallet_transactions
        where type in ('topup_crypto','topup_stars','topup_irr','topup_manual')) as total_topups_usd,
      (select coalesce(-sum(amount_usd), 0) from wallet_transactions
        where type = 'ticket_purchase') as total_ticket_sales_usd,
      (select coalesce(sum(amount_usd), 0) from wallet_transactions
        where type = 'payout') as total_payouts_usd,
      (select coalesce(sum(amount_usd), 0) from wallet_transactions
        where type = 'refund') as total_refunds_usd,
      (select coalesce(sum(amount_usd), 0) from wallet_transactions) as wallet_liability_usd,
      (select count(*) from wallet_topup_requests where status = 'pending' and method = 'manual') as pending_topups,
      (select count(*) from withdrawal_requests where status = 'pending') as pending_withdrawals,
      (select coalesce(sum(amount_usd), 0) from withdrawal_requests where status = 'pending') as pending_withdrawals_usd,
      (select count(*) from kyc_submissions where status = 'pending') as pending_kyc,
      (select count(*) from referrals) as total_referrals,
      (select coalesce(sum(amount_rial), 0) from wallet_topup_requests
        where currency = 'IRR' and status = 'confirmed') as total_topups_rial,
      (select coalesce(sum(quoted_amount_usd), 0) from wallet_topup_requests
        where currency = 'IRR' and status = 'confirmed') as total_topups_rial_usd,
      (select coalesce(sum(amount_rial), 0) from wallet_topup_requests
        where currency = 'IRR' and status = 'pending') as pending_topups_rial,
      (select coalesce(sum(amount_rial), 0) from withdrawal_requests
        where currency = 'IRR' and status = 'paid') as total_withdrawals_paid_rial,
      (select coalesce(sum(usd_held), 0) from withdrawal_requests
        where currency = 'IRR' and status = 'paid') as total_withdrawals_paid_rial_usd_held,
      (select coalesce(sum(amount_rial), 0) from withdrawal_requests
        where currency = 'IRR' and status = 'pending') as pending_withdrawals_rial
    -- cache-bust: now()
  `;
  const num = (k: string) => Number(row?.[k] ?? 0);
  return c.json({
    stats: {
      totalUsers: num("total_users"),
      openItems: num("open_items"),
      totalItems: num("total_items"),
      ticketsSold: num("tickets_sold"),
      totalTopupsUsd: num("total_topups_usd"),
      totalTicketSalesUsd: num("total_ticket_sales_usd"),
      totalPayoutsUsd: num("total_payouts_usd"),
      totalRefundsUsd: num("total_refunds_usd"),
      walletLiabilityUsd: num("wallet_liability_usd"),
      pendingTopups: num("pending_topups"),
      pendingWithdrawals: num("pending_withdrawals"),
      pendingWithdrawalsUsd: num("pending_withdrawals_usd"),
      pendingKyc: num("pending_kyc"),
      totalReferrals: num("total_referrals"),
      totalTopupsRial: num("total_topups_rial"),
      totalTopupsRialUsd: num("total_topups_rial_usd"),
      pendingTopupsRial: num("pending_topups_rial"),
      totalWithdrawalsPaidRial: num("total_withdrawals_paid_rial"),
      totalWithdrawalsPaidRialUsdHeld: num("total_withdrawals_paid_rial_usd_held"),
      pendingWithdrawalsRial: num("pending_withdrawals_rial"),
    },
  });
});

// Recent admin audit log entries.
adminStatsRoute.get("/audit-log", requireAdminAuth(), async (c) => {
  const sql = createDbClient(c.env);
  const rows = await sql<
    { id: string; action: string; entity_type: string; entity_id: string | null; metadata: unknown; created_at: Date; username: string | null }[]
  >`
    select a.id, a.action, a.entity_type, a.entity_id, a.metadata, a.created_at, ad.username
    from admin_audit_log a left join admins ad on ad.id = a.admin_id
    order by a.created_at desc limit ${limitFilter(c.req.query("limit"))}
    -- cache-bust: now()
  `;
  return c.json({
    entries: rows.map((r) => ({
      id: r.id,
      adminUsername: r.username,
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
  const rawDays = c.req.query("days");
  const days = rawDays === undefined ? 30 : Number(rawDays);
  if (!Number.isInteger(days) || days < 1 || days > 365) {
    return c.json({ error: "invalid_days" }, 400);
  }
  const sql = createDbClient(c.env);
  const rows = await sql<Record<string, string>[]>`
    with buckets as (
      select generate_series(
        (now() at time zone 'utc')::date - (${days}::int - 1),
        (now() at time zone 'utc')::date,
        interval '1 day'
      )::date as day
    )
    select b.day::text as date,
      (select count(*) from users u
        where (u.created_at at time zone 'utc')::date = b.day) as new_users,
      (select count(*) from items i
        where (i.created_at at time zone 'utc')::date = b.day) as items_created,
      (select count(*) from tickets t
        where (t.created_at at time zone 'utc')::date = b.day) as tickets_sold,
      (select coalesce(-sum(amount_usd), 0) from wallet_transactions w
        where w.type = 'ticket_purchase'
          and (w.created_at at time zone 'utc')::date = b.day) as ticket_sales_usd,
      (select coalesce(sum(amount_usd), 0) from wallet_transactions w
        where w.type in ('topup_crypto','topup_stars','topup_irr','topup_manual')
          and (w.created_at at time zone 'utc')::date = b.day) as topups_usd,
      (select coalesce(sum(amount_usd), 0) from wallet_transactions w
        where w.type = 'payout'
          and (w.created_at at time zone 'utc')::date = b.day) as payouts_usd,
      (select coalesce(sum(amount_usd), 0) from wallet_transactions w
        where w.type = 'refund'
          and (w.created_at at time zone 'utc')::date = b.day) as refunds_usd,
      (select coalesce(sum(amount_usd), 0) from withdrawal_requests wr
        where wr.status = 'paid' and wr.reviewed_at is not null
          and (wr.reviewed_at at time zone 'utc')::date = b.day) as withdrawals_paid_usd,
      (select count(*) from draws d
        where d.completed_at is not null
          and (d.completed_at at time zone 'utc')::date = b.day) as draws_completed,
      (select coalesce(sum(amount_rial), 0) from wallet_topup_requests t
        where t.currency = 'IRR' and t.status = 'confirmed' and t.confirmed_at is not null
          and (t.confirmed_at at time zone 'utc')::date = b.day) as topups_rial,
      (select coalesce(sum(amount_rial), 0) from withdrawal_requests wr
        where wr.currency = 'IRR' and wr.status = 'paid' and wr.reviewed_at is not null
          and (wr.reviewed_at at time zone 'utc')::date = b.day) as withdrawals_paid_rial
    from buckets b
    order by b.day asc
    -- cache-bust: now()
  `;
  const num = (r: Record<string, string>, k: string) => Number(r[k] ?? 0);
  return c.json({
    days,
    series: rows.map((r) => ({
      date: r.date,
      newUsers: num(r, "new_users"),
      itemsCreated: num(r, "items_created"),
      ticketsSold: num(r, "tickets_sold"),
      ticketSalesUsd: num(r, "ticket_sales_usd"),
      topupsUsd: num(r, "topups_usd"),
      payoutsUsd: num(r, "payouts_usd"),
      refundsUsd: num(r, "refunds_usd"),
      withdrawalsPaidUsd: num(r, "withdrawals_paid_usd"),
      drawsCompleted: num(r, "draws_completed"),
      topupsRial: num(r, "topups_rial"),
      withdrawalsPaidRial: num(r, "withdrawals_paid_rial"),
    })),
  });
});
