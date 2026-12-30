// Users management (27 Dec 2026 admin v2): debounced search/list, detail
// panel, signed balance adjustment with required reason + confirm showing
// the new balance, ban/unban with confirm + banned badge. Contracts in
// lib/management.ts; detail endpoint tolerated as optional (list data is
// shown immediately, detail merges in when it answers).
import { useEffect, useRef, useState } from "react";
import { IconBan, IconCash, IconSearch, IconUserCheck, IconUsers } from "@tabler/icons-react";
import { useAuth } from "@/lib/auth";
import { formatUsd } from "@/lib/charts";
import {
  adjustUserBalance,
  IdempotencyAttempt,
  fetchUserDetail,
  fetchUsers,
  setUserBanned,
  validateBalanceAdjustment,
  type AdminUser,
} from "@/lib/management";
import { ConfirmDialog, useToast } from "@/components/feedback";

export function Users() {
  const { token } = useAuth();
  const toast = useToast();
  const [query, setQuery] = useState("");
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const [selected, setSelected] = useState<AdminUser | null>(null);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      fetchUsers(token, query)
        .then((loaded) => {
          if (cancelled) return;
          setUsers(loaded);
          setError(null);
        })
        .catch((err: Error) => {
          if (!cancelled) setError(err.message || "Couldn't load users.");
        });
    }, query ? 300 : 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [token, query, nonce]);

  function openUser(user: AdminUser) {
    setSelected(user);
    if (!token) return;
    // Best-effort detail merge; a missing detail endpoint keeps list data.
    fetchUserDetail(token, user.id)
      .then((detail) => {
        if (detail) setSelected((prev) => (prev?.id === user.id ? { ...prev, ...detail } : prev));
      })
      .catch(() => {});
  }

  function applyUpdated(updated: AdminUser | null, fallback: AdminUser) {
    const next = updated ?? fallback;
    setSelected(next);
    setUsers((prev) => prev?.map((u) => (u.id === next.id ? { ...u, ...next } : u)) ?? prev);
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      <div className="page-head">
        <div>
          <h1 className="page-title">Users</h1>
          <p className="page-sub">Search players, adjust balances and manage bans.</p>
        </div>
      </div>

      <label style={{ position: "relative", maxWidth: 420 }}>
        <IconSearch
          size={17} color="var(--text-muted)"
          style={{ position: "absolute", insetInlineStart: 13, top: "50%", transform: "translateY(-50%)" }}
        />
        <input
          className="input"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search name, username, Telegram ID…"
          aria-label="Search users"
          style={{ paddingInlineStart: 38, borderRadius: 999 }}
        />
      </label>

      {selected && token && (
        <UserDetail
          key={selected.id}
          user={selected}
          token={token}
          onClose={() => setSelected(null)}
          onUpdated={applyUpdated}
          toast={toast}
        />
      )}

      {error ? (
        <div className="alert-error" role="alert" style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
          <span>{error}</span>
          <button className="btn" onClick={() => setNonce((n) => n + 1)}>Retry</button>
        </div>
      ) : users === null ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }} role="status" aria-label="Loading users">
          {[0, 1, 2].map((i) => <div key={i} className="skeleton" style={{ height: 72 }} />)}
        </div>
      ) : users.length === 0 ? (
        <div className="empty-state">
          <IconUsers size={30} stroke={1.5} style={{ marginBottom: 8 }} />
          <p style={{ margin: 0, fontSize: 14 }}>
            {query ? `No users match “${query}”.` : "No users yet."}
          </p>
        </div>
      ) : (
        <div className="row-list">
          {users.map((user) => (
            <button
              key={user.id}
              className="row-item user-row"
              onClick={() => openUser(user)}
              aria-current={selected?.id === user.id ? "true" : undefined}
            >
              <span className="user-avatar" aria-hidden="true">
                {user.displayName.replace(/^@/, "").slice(0, 1).toUpperCase()}
              </span>
              <span style={{ flex: 1, minWidth: 0, textAlign: "start" }}>
                <span style={{ display: "flex", gap: 7, alignItems: "center", flexWrap: "wrap" }}>
                  <strong style={{ fontSize: 14.5 }}>{user.displayName}</strong>
                  {user.banned && <span className="pill pill-coral">Banned</span>}
                  {user.kycStatus && <span className="pill pill-muted">KYC {user.kycStatus}</span>}
                </span>
                <span style={{ display: "block", fontSize: 12.5, color: "var(--text-secondary)", marginTop: 2 }}>
                  {user.username ? `@${user.username} · ` : ""}
                  {user.telegramId ? `TG ${user.telegramId} · ` : ""}ID {user.id}
                </span>
              </span>
              <strong style={{ fontSize: 15, whiteSpace: "nowrap" }}>
                {user.balanceUsd === undefined ? "—" : formatUsd(user.balanceUsd)}
              </strong>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function UserDetail({
  user,
  token,
  onClose,
  onUpdated,
  toast,
}: {
  user: AdminUser;
  token: string;
  onClose: () => void;
  onUpdated: (updated: AdminUser | null, fallback: AdminUser) => void;
  toast: (kind: "success" | "error", message: string) => void;
}) {
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [confirmAdjust, setConfirmAdjust] = useState(false);
  const [confirmBan, setConfirmBan] = useState(false);
  const [busy, setBusy] = useState(false);
  const panelRef = useRef<HTMLElement | null>(null);
  // Retries of an unchanged adjustment reuse the key, so a lost response
  // can't apply it twice.
  const attemptRef = useRef(new IdempotencyAttempt());

  useEffect(() => {
    attemptRef.current.invalidate();
  }, [user.id, amount, reason]);

  useEffect(() => {
    panelRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [user.id]);

  const parsed = validateBalanceAdjustment(amount, reason, user.balanceUsd);

  async function doAdjust() {
    if (!parsed.ok) return;
    setBusy(true);
    try {
      const updated = await adjustUserBalance(token, user.id, parsed.value, attemptRef.current.current());
      attemptRef.current.invalidate();
      onUpdated(updated, {
        ...user,
        balanceUsd: parsed.value.newBalanceUsd ?? user.balanceUsd,
      });
      toast(
        "success",
        `Balance ${parsed.value.amountUsd >= 0 ? "credited" : "deducted"} ${formatUsd(Math.abs(parsed.value.amountUsd))} for ${user.displayName}.`,
      );
      setAmount("");
      setReason("");
      setConfirmAdjust(false);
    } catch (err) {
      toast("error", err instanceof Error ? err.message : "Couldn't adjust balance.");
      setConfirmAdjust(false);
    } finally {
      setBusy(false);
    }
  }

  async function doBan(banReason?: string) {
    setBusy(true);
    try {
      const updated = await setUserBanned(token, user.id, !user.banned, banReason);
      onUpdated(updated, { ...user, banned: !user.banned, banReason: user.banned ? undefined : banReason });
      toast("success", user.banned ? `${user.displayName} unbanned.` : `${user.displayName} banned.`);
      setConfirmBan(false);
    } catch (err) {
      toast("error", err instanceof Error ? err.message : "Couldn't update ban state.");
      setConfirmBan(false);
    } finally {
      setBusy(false);
    }
  }

  const facts: Array<[string, string]> = [
    ["User ID", user.id],
    ...(user.username ? [["Username", `@${user.username}`] as [string, string]] : []),
    ...(user.telegramId ? [["Telegram ID", user.telegramId] as [string, string]] : []),
    ...(user.kycStatus ? [["KYC", user.kycStatus] as [string, string]] : []),
    ...(user.referralCode ? [["Referral code", user.referralCode] as [string, string]] : []),
    ...(user.ticketsCount !== undefined
      ? [["Tickets", user.ticketsCount.toLocaleString()] as [string, string]]
      : []),
    ...(user.createdAt
      ? [["Joined", new Date(user.createdAt).toLocaleDateString()] as [string, string]]
      : []),
    ...(user.banned && user.banReason ? [["Ban reason", user.banReason] as [string, string]] : []),
  ];

  return (
    <section ref={panelRef} className="card hero-card" style={{ padding: 18 }} aria-label={`User ${user.displayName}`}>
      <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
        <span className="user-avatar" style={{ width: 44, height: 44, fontSize: 17 }} aria-hidden="true">
          {user.displayName.replace(/^@/, "").slice(0, 1).toUpperCase()}
        </span>
        <div style={{ flex: 1, minWidth: 160 }}>
          <h2 style={{ margin: 0, fontSize: 18, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            {user.displayName}
            {user.banned && <span className="pill pill-coral">Banned</span>}
          </h2>
          <p style={{ margin: "3px 0 0", fontSize: 13, color: "var(--text-secondary)" }}>
            Balance{" "}
            <strong style={{ color: "var(--text-primary)", fontSize: 16 }}>
              {user.balanceUsd === undefined ? "—" : formatUsd(user.balanceUsd)}
            </strong>
          </p>
        </div>
        <button className="btn btn-ghost" onClick={onClose}>Close</button>
      </div>

      {facts.length > 0 && (
        <dl className="fact-grid">
          {facts.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}

      <hr className="stub-divider" style={{ margin: "16px 0" }} />

      <h3 className="section-title" style={{ marginBottom: 10 }}>Adjust balance</h3>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "flex-end" }}>
        <label style={{ display: "flex", flexDirection: "column", gap: 6, flex: "1 1 140px" }}>
          <span className="field-label">Amount (USD, signed)</span>
          <input
            className="input"
            type="number"
            step="0.01"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder="+10 or -5"
            aria-invalid={Boolean(formError)}
          />
        </label>
        <label style={{ display: "flex", flexDirection: "column", gap: 6, flex: "2 1 200px" }}>
          <span className="field-label">Reason (required)</span>
          <input
            className="input"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Manual top-up correction"
          />
        </label>
        <button
          className="btn btn-gold"
          disabled={busy}
          onClick={() => {
            if (!parsed.ok) {
              setFormError(parsed.error);
              return;
            }
            setFormError(null);
            setConfirmAdjust(true);
          }}
        >
          <IconCash size={16} stroke={2} /> Adjust
        </button>
      </div>
      {parsed.ok && parsed.value.newBalanceUsd !== undefined && (
        <p className="field-hint" style={{ marginTop: 8 }}>
          New balance will be <strong>{formatUsd(parsed.value.newBalanceUsd)}</strong>.
        </p>
      )}
      {formError && (
        <p className="alert-error" role="alert" style={{ marginTop: 10 }}>{formError}</p>
      )}

      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginTop: 18 }}>
        <button
          className={`btn ${user.banned ? "btn-teal" : "btn-danger-ghost"}`}
          disabled={busy}
          onClick={() => setConfirmBan(true)}
        >
          {user.banned ? <IconUserCheck size={16} stroke={2} /> : <IconBan size={16} stroke={2} />}
          {user.banned ? "Unban user" : "Ban user"}
        </button>
      </div>

      {confirmAdjust && parsed.ok && (
        <ConfirmDialog
          request={{
            title: "Adjust this balance?",
            body:
              `${parsed.value.amountUsd >= 0 ? "Credit" : "Deduct"} ${formatUsd(Math.abs(parsed.value.amountUsd))} ` +
              `${parsed.value.amountUsd >= 0 ? "to" : "from"} ${user.displayName}` +
              (parsed.value.newBalanceUsd !== undefined
                ? ` — new balance ${formatUsd(parsed.value.newBalanceUsd)}`
                : "") +
              `. Reason: “${parsed.value.reason}”`,
            confirmLabel: "Adjust balance",
            danger: parsed.value.amountUsd < 0,
          }}
          busy={busy}
          onCancel={() => setConfirmAdjust(false)}
          onConfirm={() => void doAdjust()}
        />
      )}
      {confirmBan && (
        <ConfirmDialog
          request={{
            title: user.banned ? "Unban this user?" : "Ban this user?",
            body: user.banned
              ? `${user.displayName} will be able to use the app again.`
              : `${user.displayName} will be blocked from the app. Their balance and tickets stay on record.`,
            confirmLabel: user.banned ? "Unban" : "Ban user",
            danger: !user.banned,
            ...(user.banned
              ? {}
              : { inputLabel: "Reason (optional)", inputPlaceholder: "Shown in audit activity" }),
          }}
          busy={busy}
          onCancel={() => setConfirmBan(false)}
          onConfirm={({ note }) => void doBan(note)}
        />
      )}
    </section>
  );
}
