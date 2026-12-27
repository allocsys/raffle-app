// More hub (27 Dec 2026 admin v2): Settings, audit Activity, Broadcast,
// Failed jobs (outbox DLQ) and CSV Export behind one bottom-tab destination
// on phones (and one desktop nav tab), each a section of this screen so
// nothing needs a second nav row. P3 adds the Raffle Hub queues — Sponsors
// and Campaigns (lazy-loaded like the other non-landing screens) — as the
// first sections, with pending counts from the shared stats fetch.
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import {
  IconActivity,
  IconAlertTriangle,
  IconDownload,
  IconHistory,
  IconRefresh,
  IconSpeakerphone,
  IconSettings,
  IconTicket,
  IconKey,
} from "@tabler/icons-react";
import { useAuth } from "@/lib/auth";
import {
  downloadBackup,
  downloadExport,
  restoreBackupFile,
  EXPORT_KINDS,
  fetchAuditPage,
  fetchFailedJobs,
  formatAge,
  IdempotencyAttempt,
  requeueJob,
  sendBroadcast,
  validateBroadcast,
  type AuditEntry,
  type ExportKind,
  type FailedJob,
} from "@/lib/management";
import { ConfirmDialog, useToast } from "@/components/feedback";
import { badgeText, sanitizePendingCount } from "@/lib/charts";
import { Settings } from "@/screens/Settings";

const Sponsors = lazy(() => import("@/screens/Sponsors").then((m) => ({ default: m.Sponsors })));
const Campaigns = lazy(() => import("@/screens/Campaigns").then((m) => ({ default: m.Campaigns })));
const AgentTokens = lazy(() => import("@/screens/AgentTokens").then((m) => ({ default: m.AgentTokens })));

export type MoreSection =
  | "sponsors"
  | "campaigns"
  | "settings"
  | "activity"
  | "broadcast"
  | "failed"
  | "export"
  | "agent-tokens";

const SECTIONS: Array<{ key: MoreSection; label: string; icon: typeof IconSettings }> = [
  { key: "sponsors", label: "Sponsors", icon: IconSpeakerphone },
  { key: "campaigns", label: "Campaigns", icon: IconTicket },
  { key: "settings", label: "Settings", icon: IconSettings },
  { key: "activity", label: "Activity", icon: IconHistory },
  { key: "broadcast", label: "Broadcast", icon: IconSpeakerphone },
  { key: "failed", label: "Failed jobs", icon: IconAlertTriangle },
  { key: "export", label: "Export", icon: IconDownload },
  { key: "agent-tokens", label: "Agent tokens", icon: IconKey },
];

export function More({
  section,
  onSectionChange,
  hubPending,
}: {
  section: MoreSection;
  onSectionChange: (section: MoreSection) => void;
  /** Pending sponsor applications / campaign reviews+escrow from the shared
   *  stats fetch. null/undefined = stats not loaded yet: badge space is
   *  reserved but no count is claimed. */
  hubPending?: { sponsors: number; campaigns: number } | null;
}) {
  const pendingFor = (key: MoreSection): number =>
    sanitizePendingCount(
      key === "sponsors" ? hubPending?.sponsors : key === "campaigns" ? hubPending?.campaigns : 0,
    );
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      <div className="page-head">
        <div>
          <h1 className="page-title">More</h1>
          <p className="page-sub">Sponsors, campaigns, settings, audit activity, broadcasts, failed jobs and data export.</p>
        </div>
      </div>
      <div className="section-tabs" role="group" aria-label="More sections">
        {SECTIONS.map(({ key, label, icon: Icon }) => {
          const pending = pendingFor(key);
          const badge = badgeText(pending);
          const isQueue = key === "sponsors" || key === "campaigns";
          return (
            <button
              key={key}
              className="chip"
              aria-pressed={section === key}
              aria-label={badge ? `${label}, ${pending} pending` : label}
              onClick={() => onSectionChange(key)}
            >
              <Icon size={16} stroke={2} aria-hidden="true" />
              {label}
              {/* Queue chips always reserve the badge slot so counts loading
                  in (or clearing) never widen the chip or reflow the row. */}
              {isQueue && (
                <span className="nav-badge-slot" aria-hidden="true">
                  {badge && <span className="nav-badge">{badge}</span>}
                </span>
              )}
            </button>
          );
        })}
      </div>
      {(section === "sponsors" || section === "campaigns") && (
        <Suspense
          fallback={
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }} role="status" aria-label="Loading">
              {/* Match the queue screens' own skeletons (filter row + rows)
                  so the lazy chunk landing doesn't shift the page. */}
              <div className="skeleton queue-filter-skeleton" />
              {[0, 1, 2].map((i) => (
                <div key={i} className="skeleton" style={{ height: section === "campaigns" ? 148 : 128 }} />
              ))}
            </div>
          }
        >
          <div className="screen-enter" key={section}>
            {section === "sponsors" ? <Sponsors /> : <Campaigns />}
          </div>
        </Suspense>
      )}
      {section === "settings" && <Settings />}
      {section === "activity" && <Activity />}
      {section === "broadcast" && <Broadcast />}
      {section === "failed" && <FailedJobs />}
      {section === "export" && (
        <>
          <ExportData />
          <Backup />
          <Restore />
        </>
      )}
      {section === "agent-tokens" && (
        <Suspense fallback={<div className="skeleton" style={{ height: 320 }} role="status" aria-label="Loading agent tokens" />}>
          <AgentTokens />
        </Suspense>
      )}
    </div>
  );
}

function Activity() {
  const { token } = useAuth();
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    fetchAuditPage(token)
      .then((page) => {
        if (cancelled) return;
        setEntries(page.entries);
        setNextCursor(page.nextCursor);
        setError(null);
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message || "Couldn't load activity.");
      });
    return () => {
      cancelled = true;
    };
  }, [token, nonce]);

  async function loadMore() {
    if (!token || !nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await fetchAuditPage(token, nextCursor);
      setEntries((prev) => {
        const seen = new Set((prev ?? []).map((e) => e.id));
        return [...(prev ?? []), ...page.entries.filter((e) => !seen.has(e.id))];
      });
      setNextCursor(page.nextCursor);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't load more activity.");
    } finally {
      setLoadingMore(false);
    }
  }

  if (error && entries === null) {
    return (
      <div className="alert-error" role="alert" style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
        <span>{error}</span>
        <button className="btn" onClick={() => setNonce((n) => n + 1)}>Retry</button>
      </div>
    );
  }
  if (entries === null) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }} role="status" aria-label="Loading activity">
        {[0, 1, 2].map((i) => <div key={i} className="skeleton" style={{ height: 64 }} />)}
      </div>
    );
  }
  if (entries.length === 0) {
    return (
      <div className="empty-state">
        <IconActivity size={30} stroke={1.5} style={{ marginBottom: 8 }} />
        <p style={{ margin: 0, fontSize: 14 }}>No admin activity recorded yet.</p>
      </div>
    );
  }
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div className="row-list">
        {entries.map((entry) => (
          <div key={entry.id} className="row-item">
            <div style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
              <strong style={{ fontSize: 14 }}>{humanizeAction(entry.action)}</strong>
              {entry.target && <span className="pill pill-violet">{entry.target}</span>}
              <span style={{ marginInlineStart: "auto", fontSize: 12, color: "var(--text-muted)", whiteSpace: "nowrap" }}>
                {entry.createdAt ? new Date(entry.createdAt).toLocaleString() : ""}
              </span>
            </div>
            {(entry.actor || entry.detail) && (
              <p style={{ margin: "4px 0 0", fontSize: 12.5, color: "var(--text-secondary)", lineHeight: 1.5 }}>
                {entry.actor ? `by ${entry.actor}` : ""}
                {entry.actor && entry.detail ? " · " : ""}
                {entry.detail ?? ""}
              </p>
            )}
          </div>
        ))}
      </div>
      {error && <p className="alert-error" role="alert">{error}</p>}
      {nextCursor && (
        <button className="btn" onClick={() => void loadMore()} disabled={loadingMore} style={{ alignSelf: "center" }}>
          {loadingMore ? "Loading…" : "Load more"}
        </button>
      )}
    </div>
  );
}

/** "user.balance_adjusted" -> "User balance adjusted". */
export function humanizeAction(action: string): string {
  const words = action.replace(/[._-]+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : "Activity";
}

function Broadcast() {
  const { token } = useAuth();
  const toast = useToast();
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  // One Idempotency-Key per compose attempt: retries reuse it (backend
  // replays instead of double-sending), edits/success mint a fresh one.
  const attemptRef = useRef(new IdempotencyAttempt());

  async function doSend() {
    if (!token) return;
    const parsed = validateBroadcast(title, body);
    if (!parsed.ok) return;
    setBusy(true);
    try {
      const result = await sendBroadcast(
        token,
        parsed.value.title,
        parsed.value.body,
        attemptRef.current.current(),
      );
      attemptRef.current.invalidate();
      toast(
        "success",
        result.idempotentReplay
          ? "Already sent — this broadcast wasn't sent twice."
          : result.recipients === null
            ? "Broadcast sent."
            : `Broadcast sent to ${result.recipients.toLocaleString()} recipient${result.recipients === 1 ? "" : "s"}.`,
      );
      setTitle("");
      setBody("");
      setConfirming(false);
    } catch (err) {
      toast("error", err instanceof Error ? err.message : "Couldn't send broadcast.");
      setConfirming(false);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card" style={{ padding: 18 }} aria-label="Broadcast message">
      <h2 className="section-title" style={{ marginBottom: 6 }}>Broadcast to all users</h2>
      <p style={{ fontSize: 13, color: "var(--text-secondary)", margin: "0 0 14px", lineHeight: 1.5 }}>
        Sends a notification to every player. This can't be unsent — check the wording first.
      </p>
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <label style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <span className="field-label">Title</span>
          <input
            className="input"
            value={title}
            maxLength={120}
            onChange={(e) => { setTitle(e.target.value); attemptRef.current.invalidate(); }}
            placeholder="e.g. New raffle just dropped 🎟️"
          />
          <span className="field-hint">{title.trim().length}/120</span>
        </label>
        <label style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <span className="field-label">Message</span>
          <textarea
            className="input"
            value={body}
            maxLength={2000}
            rows={4}
            onChange={(e) => { setBody(e.target.value); attemptRef.current.invalidate(); }}
            placeholder="What should players know?"
            style={{ resize: "vertical" }}
          />
          <span className="field-hint">{body.trim().length}/2000</span>
        </label>
        {formError && <p className="alert-error" role="alert" style={{ margin: 0 }}>{formError}</p>}
        <button
          className="btn btn-gold"
          disabled={busy}
          style={{ alignSelf: "flex-start" }}
          onClick={() => {
            const parsed = validateBroadcast(title, body);
            if (!parsed.ok) {
              setFormError(parsed.error);
              return;
            }
            setFormError(null);
            setConfirming(true);
          }}
        >
          <IconSpeakerphone size={16} stroke={2} /> Review &amp; send
        </button>
      </div>
      {confirming && (
        <ConfirmDialog
          request={{
            title: "Send this broadcast?",
            body: `“${title.trim()}” — ${body.trim()}`,
            confirmLabel: "Send to everyone",
          }}
          busy={busy}
          onCancel={() => setConfirming(false)}
          onConfirm={() => void doSend()}
        />
      )}
    </section>
  );
}

function FailedJobs() {
  const { token } = useAuth();
  const toast = useToast();
  const [jobs, setJobs] = useState<FailedJob[] | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [nonce, setNonce] = useState(0);
  const [confirmJob, setConfirmJob] = useState<FailedJob | null>(null);
  const [requeueingId, setRequeueingId] = useState<string | null>(null);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    fetchFailedJobs(token)
      .then((page) => {
        if (cancelled) return;
        setJobs(page.jobs);
        setNextCursor(page.nextCursor);
        setError(null);
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message || "Couldn't load failed jobs.");
      });
    return () => {
      cancelled = true;
    };
  }, [token, nonce]);

  async function loadMore() {
    if (!token || !nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await fetchFailedJobs(token, nextCursor);
      setJobs((prev) => {
        const seen = new Set((prev ?? []).map((j) => j.id));
        return [...(prev ?? []), ...page.jobs.filter((j) => !seen.has(j.id))];
      });
      setNextCursor(page.nextCursor);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't load more failed jobs.");
    } finally {
      setLoadingMore(false);
    }
  }

  async function doRequeue(job: FailedJob) {
    if (!token || requeueingId) return;
    setRequeueingId(job.id);
    try {
      await requeueJob(token, job.id);
      setJobs((prev) => (prev ?? []).filter((j) => j.id !== job.id));
      setConfirmJob(null);
      toast("success", `${humanizeAction(job.type)} job requeued.`);
    } catch (err) {
      toast("error", err instanceof Error ? err.message : "Couldn't requeue this job.");
      setConfirmJob(null);
    } finally {
      setRequeueingId(null);
    }
  }

  if (error && jobs === null) {
    return (
      <div className="alert-error" role="alert" style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
        <span>{error}</span>
        <button className="btn" onClick={() => setNonce((n) => n + 1)}>Retry</button>
      </div>
    );
  }
  if (jobs === null) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }} role="status" aria-label="Loading failed jobs">
        {[0, 1, 2].map((i) => <div key={i} className="skeleton" style={{ height: 72 }} />)}
      </div>
    );
  }
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <p style={{ fontSize: 13, color: "var(--text-secondary)", margin: 0, lineHeight: 1.5 }}>
        Background jobs that exhausted their retries. Requeueing puts a job back in the
        outbox to run again — it's recorded in the audit activity.
      </p>
      {jobs.length === 0 ? (
        <div className="empty-state">
          <IconActivity size={30} stroke={1.5} style={{ marginBottom: 8 }} />
          <p style={{ margin: 0, fontSize: 14 }}>No failed jobs — the queue is clear.</p>
        </div>
      ) : (
        <div className="row-list">
          {jobs.map((job) => {
            const age = formatAge(job.updatedAt ?? job.createdAt);
            return (
              <div key={job.id} className="row-item">
                <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  <strong style={{ fontSize: 14 }}>{humanizeAction(job.type)}</strong>
                  {job.attempts !== undefined && (
                    <span className="pill pill-coral">
                      {job.attempts} attempt{job.attempts === 1 ? "" : "s"}
                    </span>
                  )}
                  {age && (
                    <span style={{ fontSize: 12, color: "var(--text-muted)", whiteSpace: "nowrap" }}>
                      failed {age}
                    </span>
                  )}
                  <button
                    className="btn"
                    style={{ marginInlineStart: "auto", minHeight: 44 }}
                    disabled={requeueingId !== null}
                    onClick={() => setConfirmJob(job)}
                  >
                    <IconRefresh size={16} stroke={2} />
                    {requeueingId === job.id ? "Requeueing…" : "Requeue"}
                  </button>
                </div>
                {job.lastError && (
                  <p style={{ margin: "6px 0 0", fontSize: 12.5, color: "var(--text-secondary)", lineHeight: 1.5, overflowWrap: "anywhere" }}>
                    {job.lastError}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}
      {error && <p className="alert-error" role="alert">{error}</p>}
      {nextCursor && (
        <button className="btn" onClick={() => void loadMore()} disabled={loadingMore} style={{ alignSelf: "center" }}>
          {loadingMore ? "Loading…" : "Load more"}
        </button>
      )}
      {confirmJob && (
        <ConfirmDialog
          request={{
            title: "Requeue this job?",
            body: `${humanizeAction(confirmJob.type)}${confirmJob.attempts !== undefined ? ` after ${confirmJob.attempts} attempt${confirmJob.attempts === 1 ? "" : "s"}` : ""} will run again from the outbox.`,
            confirmLabel: "Requeue job",
          }}
          busy={requeueingId !== null}
          onCancel={() => setConfirmJob(null)}
          onConfirm={() => void doRequeue(confirmJob)}
        />
      )}
    </div>
  );
}

function ExportData() {
  const { token } = useAuth();
  const toast = useToast();
  const [busyKind, setBusyKind] = useState<ExportKind | null>(null);

  async function doExport(kind: ExportKind, label: string) {
    if (!token || busyKind) return;
    setBusyKind(kind);
    try {
      await downloadExport(token, kind);
      toast("success", `${label} export downloaded.`);
    } catch (err) {
      toast("error", err instanceof Error ? err.message : `Couldn't export ${label.toLowerCase()}.`);
    } finally {
      setBusyKind(null);
    }
  }

  return (
    <section className="card" style={{ padding: 18 }} aria-label="Export data">
      <h2 className="section-title" style={{ marginBottom: 6 }}>Export CSV</h2>
      <p style={{ fontSize: 13, color: "var(--text-secondary)", margin: "0 0 14px", lineHeight: 1.5 }}>
        Downloads are generated by the server with your admin session — treat the files as
        sensitive player/financial data.
      </p>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 10 }}>
        {EXPORT_KINDS.map(({ kind, label }) => (
          <button
            key={kind}
            className="btn"
            disabled={busyKind !== null}
            onClick={() => void doExport(kind, label)}
          >
            <IconDownload size={16} stroke={2} />
            {busyKind === kind ? "Preparing…" : label}
          </button>
        ))}
      </div>
    </section>
  );
}

function Backup() {
  const { token } = useAuth();
  const toast = useToast();
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);

  async function doBackup() {
    if (!token || !password) return;
    setBusy(true);
    try {
      await downloadBackup(token, password);
      setPassword("");
      toast("success", "Backup downloaded.");
    } catch (err) {
      toast("error", err instanceof Error ? err.message : "Couldn't create the backup.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card" style={{ padding: 18, marginTop: 14 }} aria-label="Database backup">
      <h2 className="section-title" style={{ marginBottom: 6 }}>Database backup</h2>
      <p style={{ marginTop: 0 }}>
        Downloads all data, including personal details and password hashes. Keep the file private.
      </p>
      <input
        type="password"
        aria-label="Your password"
        placeholder="Your password"
        autoComplete="current-password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        style={{ width: "100%", marginBottom: 10, padding: "10px 12px" }}
      />
      <button type="button" className="btn btn-gold" disabled={busy || !password} onClick={() => void doBackup()}>
        {busy ? "Preparing…" : "Download backup"}
      </button>
    </section>
  );
}

function Restore() {
  const { token, logout } = useAuth();
  const toast = useToast();
  const [file, setFile] = useState<File | null>(null);
  const [password, setPassword] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);

  async function doRestore() {
    if (!token || !file || !password || !confirmed) return;
    setBusy(true);
    try {
      await restoreBackupFile(token, password, file);
      toast("success", "Restored. Sign in with the account from the backup.");
      logout();
    } catch (err) {
      toast("error", err instanceof Error ? err.message : "Couldn't restore the backup.");
      setBusy(false);
    }
  }

  return (
    <section className="card" style={{ padding: 18, marginTop: 14 }} aria-label="Restore backup">
      <h2 className="section-title" style={{ marginBottom: 6 }}>Restore backup</h2>
      <p style={{ marginTop: 0 }}>
        Only works on a new database. It replaces all accounts, including this one.
      </p>
      <input
        type="file"
        aria-label="Backup file"
        accept=".gz,.json"
        onChange={(e) => setFile(e.target.files?.[0] ?? null)}
        style={{ width: "100%", marginBottom: 10 }}
      />
      <input
        type="password"
        aria-label="Current password"
        placeholder="Current password"
        autoComplete="current-password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        style={{ width: "100%", marginBottom: 10, padding: "10px 12px" }}
      />
      <label style={{ display: "flex", gap: 8, marginBottom: 10 }}>
        <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
        Replace the data with this backup
      </label>
      <button
        type="button"
        className="btn btn-gold"
        disabled={busy || !file || !password || !confirmed}
        onClick={() => void doRestore()}
      >
        {busy ? "Restoring…" : "Restore"}
      </button>
    </section>
  );
}
