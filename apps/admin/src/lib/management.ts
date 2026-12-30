// Management contracts (27 Dec 2026 admin v2): Users, audit activity,
// broadcast, CSV export. Charlie builds the backend in parallel against
// these shapes, so every normalizer tolerates wrapper/alias variants and
// never invents data — unknown fields stay undefined and the UI hides them.
import { apiErrorMessage, apiFetch } from "@/lib/api";

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function pick(record: Record<string, unknown>, keys: string[]): unknown {
  for (const key of keys) {
    if (record[key] !== undefined && record[key] !== null) return record[key];
  }
  return undefined;
}

function num(value: unknown): number | undefined {
  const n = Number(value);
  return value === undefined || value === null || value === "" || !Number.isFinite(n)
    ? undefined
    : n;
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function extractMessage(
  body: unknown,
  fallback: string,
  res?: Pick<Response, "status" | "headers">,
): string {
  return apiErrorMessage(body, fallback, res?.status, res?.headers);
}

async function requestJson(
  token: string,
  path: string,
  options: { method?: "GET" | "POST"; body?: unknown; headers?: Record<string, string> } = {},
  fallback = "Request failed.",
): Promise<unknown> {
  const res = await apiFetch(path, { token, method: options.method ?? "GET", body: options.body, headers: options.headers });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(extractMessage(data, fallback, res));
  return data;
}

// --- Users -----------------------------------------------------------------

export interface AdminUser {
  id: string;
  displayName: string;
  username?: string;
  telegramId?: string;
  balanceUsd?: number;
  banned: boolean;
  banReason?: string;
  kycStatus?: string;
  referralCode?: string;
  ticketsCount?: number;
  createdAt?: string;
}

export function normalizeUser(raw: unknown): AdminUser | null {
  const r = asRecord(raw);
  const id = pick(r, ["id", "userId", "_id"]);
  if (id === undefined) return null;
  const username = str(pick(r, ["username", "telegramUsername"]));
  const first = str(pick(r, ["firstName", "first_name"]));
  const last = str(pick(r, ["lastName", "last_name"]));
  const name = str(pick(r, ["name", "displayName", "fullName"]));
  const status = str(pick(r, ["status"]));
  return {
    id: String(id),
    displayName:
      name ?? ([first, last].filter(Boolean).join(" ") || (username ? `@${username}` : `User ${String(id)}`)),
    username,
    telegramId: (() => {
      const v = pick(r, ["telegramId", "telegram_id", "tgId"]);
      return v === undefined ? undefined : String(v);
    })(),
    balanceUsd: num(pick(r, ["balanceUsd", "walletBalanceUsd", "balance", "walletUsd"])),
    banned: Boolean(pick(r, ["banned", "isBanned"])) || status === "banned",
    banReason: str(pick(r, ["banReason", "bannedReason"])),
    kycStatus: str(pick(r, ["kycStatus", "kyc_status"])),
    referralCode: str(pick(r, ["referralCode", "referral_code"])),
    ticketsCount: num(pick(r, ["ticketsCount", "ticketCount", "tickets"])),
    createdAt: str(pick(r, ["createdAt", "created_at", "joinedAt"])),
  };
}

export function normalizeUsers(data: unknown): AdminUser[] {
  const r = asRecord(data);
  const rows = Array.isArray(data)
    ? data
    : Array.isArray(r.users)
      ? r.users
      : Array.isArray(r.items)
        ? r.items
        : Array.isArray(r.results)
          ? r.results
          : [];
  return rows.map(normalizeUser).filter((u): u is AdminUser => u !== null);
}

export async function fetchUsers(token: string, query: string): Promise<AdminUser[]> {
  const q = query.trim();
  const path = q ? `/api/admin/users?q=${encodeURIComponent(q)}` : "/api/admin/users";
  return normalizeUsers(await requestJson(token, path, {}, "Couldn't load users."));
}

/** Detail may 404 until Charlie ships it — caller falls back to list data. */
export async function fetchUserDetail(token: string, id: string): Promise<AdminUser | null> {
  const data = await requestJson(
    token,
    `/api/admin/users/${encodeURIComponent(id)}`,
    {},
    "Couldn't load user.",
  );
  const r = asRecord(data);
  return normalizeUser(r.user ?? data);
}

export interface BalanceAdjustment {
  amountUsd: number;
  reason: string;
  /** Balance after adjustment, when the current balance is known. */
  newBalanceUsd?: number;
}

/** Signed amount + required reason; resulting balance must not go negative. */
export function validateBalanceAdjustment(
  amountInput: string,
  reason: string,
  currentBalanceUsd?: number,
): { ok: true; value: BalanceAdjustment } | { ok: false; error: string } {
  const amountUsd = Number(amountInput);
  if (!amountInput.trim() || !Number.isFinite(amountUsd) || amountUsd === 0) {
    return { ok: false, error: "Enter a non-zero amount (negative to deduct)." };
  }
  if (Math.abs(amountUsd) > 1_000_000) {
    return { ok: false, error: "Amount must be within ±$1,000,000." };
  }
  if (!reason.trim()) return { ok: false, error: "A reason is required." };
  const newBalanceUsd =
    currentBalanceUsd === undefined
      ? undefined
      : Math.round((currentBalanceUsd + amountUsd) * 100) / 100;
  if (newBalanceUsd !== undefined && newBalanceUsd < 0) {
    return {
      ok: false,
      error: `That would take the balance below $0 (now $${currentBalanceUsd!.toFixed(2)}).`,
    };
  }
  return { ok: true, value: { amountUsd, reason: reason.trim(), newBalanceUsd } };
}

export async function adjustUserBalance(
  token: string,
  id: string,
  adjustment: BalanceAdjustment,
  idempotencyKey: string,
): Promise<AdminUser | null> {
  const data = await requestJson(
    token,
    `/api/admin/users/${encodeURIComponent(id)}/adjust-balance`,
    { method: "POST", body: { amountUsd: adjustment.amountUsd, reason: adjustment.reason }, headers: { "Idempotency-Key": idempotencyKey } },
    "Couldn't adjust balance.",
  );
  const r = asRecord(data);
  return normalizeUser(r.user ?? data);
}

export async function setUserBanned(
  token: string,
  id: string,
  banned: boolean,
  reason?: string,
): Promise<AdminUser | null> {
  const data = await requestJson(
    token,
    `/api/admin/users/${encodeURIComponent(id)}/ban`,
    { method: "POST", body: { banned, ...(reason?.trim() ? { reason: reason.trim() } : {}) } },
    banned ? "Couldn't ban user." : "Couldn't unban user.",
  );
  const r = asRecord(data);
  return normalizeUser(r.user ?? data);
}

// --- Audit activity ----------------------------------------------------------

export interface AuditEntry {
  id: string;
  action: string;
  actor?: string;
  target?: string;
  detail?: string;
  createdAt?: string;
}

export function normalizeAuditEntry(raw: unknown, index = 0): AuditEntry {
  const r = asRecord(raw);
  const targetType = str(pick(r, ["targetType", "entityType", "resourceType"]));
  const targetId = pick(r, ["targetId", "entityId", "resourceId"]);
  const target =
    str(pick(r, ["target", "targetLabel"])) ??
    (targetType ? `${targetType}${targetId !== undefined ? ` ${String(targetId)}` : ""}` : undefined);
  const metadata = pick(r, ["metadata", "details", "detail", "payload"]);
  return {
    id: String(pick(r, ["id", "_id"]) ?? `audit-${index}`),
    action: str(pick(r, ["action", "type", "event", "eventType"])) ?? "activity",
    actor: str(pick(r, ["actor", "actorName", "admin", "adminUsername", "performedBy"])),
    target,
    detail:
      str(pick(r, ["message", "description", "reason", "note"])) ??
      (metadata && typeof metadata === "object" ? summarizeMetadata(metadata) : undefined),
    createdAt: str(pick(r, ["createdAt", "created_at", "timestamp", "at"])),
  };
}

function summarizeMetadata(metadata: object): string | undefined {
  const parts = Object.entries(metadata as Record<string, unknown>)
    .filter(([, v]) => ["string", "number", "boolean"].includes(typeof v))
    .slice(0, 4)
    .map(([k, v]) => `${k}: ${String(v)}`);
  return parts.length ? parts.join(" · ") : undefined;
}

export function normalizeAuditPage(data: unknown): {
  entries: AuditEntry[];
  nextCursor: string | null;
} {
  const r = asRecord(data);
  const rows = Array.isArray(data)
    ? data
    : Array.isArray(r.entries)
      ? r.entries
      : Array.isArray(r.audit)
        ? r.audit
        : Array.isArray(r.items)
          ? r.items
          : Array.isArray(r.events)
            ? r.events
            : [];
  const cursor = pick(r, ["nextCursor", "next_cursor", "cursor"]);
  return {
    entries: rows.map((row, i) => normalizeAuditEntry(row, i)),
    nextCursor: cursor === undefined || cursor === null ? null : String(cursor),
  };
}

export async function fetchAuditPage(
  token: string,
  cursor?: string | null,
  limit = 30,
): Promise<{ entries: AuditEntry[]; nextCursor: string | null }> {
  const params = new URLSearchParams({ limit: String(limit) });
  if (cursor) params.set("cursor", cursor);
  return normalizeAuditPage(
    await requestJson(token, `/api/admin/audit?${params}`, {}, "Couldn't load activity."),
  );
}

// --- Broadcast -----------------------------------------------------------------

export function validateBroadcast(
  title: string,
  body: string,
): { ok: true; value: { title: string; body: string } } | { ok: false; error: string } {
  if (!title.trim()) return { ok: false, error: "A title is required." };
  if (title.trim().length > 120) return { ok: false, error: "Title must be 120 characters or fewer." };
  if (!body.trim()) return { ok: false, error: "A message body is required." };
  if (body.trim().length > 2000) return { ok: false, error: "Body must be 2000 characters or fewer." };
  return { ok: true, value: { title: title.trim(), body: body.trim() } };
}

/** Recipients count from whatever shape the backend returns; null if absent. */
export function broadcastRecipients(data: unknown): number | null {
  const r = asRecord(data);
  const nested = asRecord(r.broadcast ?? r.result);
  const value = num(
    pick(r, ["recipients", "recipientCount", "sent", "sentCount", "delivered", "count"]) ??
      pick(nested, ["recipients", "recipientCount", "sent", "sentCount", "delivered", "count"]),
  );
  return value === undefined ? null : value;
}

/**
 * One Idempotency-Key per compose attempt: retries of the same attempt
 * (double-tap, network retry, confirm re-opened without edits) reuse the
 * key so the backend can replay instead of double-sending; editing the
 * copy or a successful send starts a fresh attempt with a fresh key.
 */
export class IdempotencyAttempt {
  private key: string | null = null;

  constructor(private readonly generate: () => string = () => crypto.randomUUID()) {}

  /** Key for the current attempt, minting one on first use. */
  current(): string {
    this.key ??= this.generate();
    return this.key;
  }

  /** Copy edited or attempt completed — next send is a new attempt. */
  invalidate(): void {
    this.key = null;
  }
}

export interface BroadcastResult {
  recipients: number | null;
  /** Backend replayed an earlier send with the same Idempotency-Key. */
  idempotentReplay: boolean;
}

export async function sendBroadcast(
  token: string,
  title: string,
  body: string,
  idempotencyKey: string,
): Promise<BroadcastResult> {
  const data = await requestJson(
    token,
    "/api/admin/broadcast",
    {
      method: "POST",
      body: { title, body },
      headers: { "Idempotency-Key": idempotencyKey },
    },
    "Couldn't send broadcast.",
  );
  const r = asRecord(data);
  const nested = asRecord(r.broadcast ?? r.result);
  return {
    recipients: broadcastRecipients(data),
    idempotentReplay: Boolean(r.idempotentReplay ?? nested.idempotentReplay),
  };
}

// --- CSV export ------------------------------------------------------------------

export const EXPORT_KINDS = [
  { kind: "users", label: "Users" },
  { kind: "topups", label: "Top-ups" },
  { kind: "withdrawals", label: "Withdrawals" },
  { kind: "tickets", label: "Tickets" },
] as const;

export type ExportKind = (typeof EXPORT_KINDS)[number]["kind"];

export function exportPath(kind: ExportKind): string {
  return `/api/admin/export/${kind}.csv`;
}

export function exportFilename(kind: ExportKind, date = new Date()): string {
  return `raffle-${kind}-${date.toISOString().slice(0, 10)}.csv`;
}

/** Authenticated download: token goes in the header, never the URL. */
export async function downloadExport(token: string, kind: ExportKind): Promise<void> {
  const res = await apiFetch(exportPath(kind), { token });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(extractMessage(data, `Couldn't export ${kind}.`, res));
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement("a");
    a.href = url;
    a.download = exportFilename(kind);
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    URL.revokeObjectURL(url);
  }
}

// --- Full database backup ------------------------------------------------------

export async function downloadBackup(
  token: string,
  password: string,
): Promise<void> {
  const res = await apiFetch("/api/admin/backup", {
    method: "POST",
    token,
    body: { password },
    timeoutMs: 120_000,
  });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(extractMessage(data, "Couldn't create the backup.", res));
  }
  const url = URL.createObjectURL(await res.blob());
  try {
    const a = document.createElement("a");
    a.href = url;
    a.download = `raffle-backup-${new Date().toISOString().slice(0, 10)}.json.gz`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function restoreBackupFile(
  token: string,
  password: string,
  file: File,
): Promise<void> {
  const form = new FormData();
  form.append("password", password);
  form.append("file", file);
  const res = await apiFetch("/api/admin/restore", {
    method: "POST",
    token,
    body: form,
    timeoutMs: 120_000,
  });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(extractMessage(data, "Couldn't restore the backup.", res));
  }
}

// --- Failed jobs (outbox DLQ) --------------------------------------------------
// GET /api/admin/outbox?status=failed&limit=&cursor= ; POST /:id/requeue
// (audit-logged server-side). Shapes normalized defensively like the rest.

export interface FailedJob {
  id: string;
  type: string;
  attempts?: number;
  lastError?: string;
  status?: string;
  createdAt?: string;
  updatedAt?: string;
}

export function normalizeFailedJob(raw: unknown, index = 0): FailedJob {
  const r = asRecord(raw);
  const error = pick(r, ["lastError", "last_error", "error", "errorMessage", "failureReason"]);
  return {
    id: String(pick(r, ["id", "_id", "jobId"]) ?? `job-${index}`),
    type: str(pick(r, ["type", "jobType", "kind", "eventType", "name"])) ?? "job",
    attempts: num(pick(r, ["attempts", "attemptCount", "attempt_count", "retries"])),
    lastError:
      typeof error === "string" && error.trim()
        ? error.trim()
        : error && typeof error === "object"
          ? str(asRecord(error).message)
          : undefined,
    status: str(pick(r, ["status", "state"])),
    createdAt: str(pick(r, ["createdAt", "created_at", "queuedAt", "enqueuedAt"])),
    updatedAt: str(pick(r, ["updatedAt", "updated_at", "failedAt", "lastAttemptAt"])),
  };
}

export function normalizeOutboxPage(data: unknown): {
  jobs: FailedJob[];
  nextCursor: string | null;
} {
  const r = asRecord(data);
  const rows = Array.isArray(data)
    ? data
    : Array.isArray(r.jobs)
      ? r.jobs
      : Array.isArray(r.outbox)
        ? r.outbox
        : Array.isArray(r.items)
          ? r.items
          : Array.isArray(r.entries)
            ? r.entries
            : Array.isArray(r.results)
              ? r.results
              : [];
  const cursor = pick(r, ["nextCursor", "next_cursor", "cursor"]);
  return {
    jobs: rows.map((row, i) => normalizeFailedJob(row, i)),
    nextCursor: cursor === undefined || cursor === null ? null : String(cursor),
  };
}

export async function fetchFailedJobs(
  token: string,
  cursor?: string | null,
  limit = 30,
): Promise<{ jobs: FailedJob[]; nextCursor: string | null }> {
  const params = new URLSearchParams({ status: "failed", limit: String(limit) });
  if (cursor) params.set("cursor", cursor);
  return normalizeOutboxPage(
    await requestJson(token, `/api/admin/outbox?${params}`, {}, "Couldn't load failed jobs."),
  );
}

export async function requeueJob(token: string, id: string): Promise<void> {
  await requestJson(
    token,
    `/api/admin/outbox/${encodeURIComponent(id)}/requeue`,
    { method: "POST" },
    "Couldn't requeue this job.",
  );
}

/** Compact age for a job timestamp: "just now", "5m ago", "3h ago", "2d ago". */
export function formatAge(iso: string | undefined, nowMs = Date.now()): string | null {
  if (!iso) return null;
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return null;
  const seconds = Math.max(0, Math.floor((nowMs - at) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}
