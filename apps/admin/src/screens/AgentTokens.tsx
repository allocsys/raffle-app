// Agent tokens (27 Dec 2026): scoped API tokens for waley. Create/list/revoke
// against /api/admin/agent-tokens (admin JWT only). Raw token shown once.
// Money approvals, bans, broadcast and token management are never reachable
// with an agent token, whatever its scopes (backend allowlist, default deny).
import { useEffect, useState } from "react";
import { IconKey, IconCopy, IconCheck } from "@tabler/icons-react";
import { useAuth } from "@/lib/auth";
import { apiFetch } from "@/lib/api";
import { ConfirmDialog, useToast } from "@/components/feedback";

const SCOPES = [
  { key: "items:write", label: "Items", hint: "Create, edit, pause, end and clone listings" },
  { key: "settings:write", label: "Settings", hint: "Rate, payment instructions, sponsor economics" },
  { key: "reports:read", label: "Reports", hint: "Stats, exports, audit activity, failed jobs" },
  { key: "queues:read", label: "Queues (read)", hint: "See top-ups, withdrawals, sponsors, users — no approving" },
] as const;

interface AgentToken {
  id: number;
  name: string;
  scopes: string[];
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

function fmt(v: string | null): string {
  if (!v) return "—";
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleString();
}

export function AgentTokens() {
  const { token } = useAuth();
  const toast = useToast();
  const [tokens, setTokens] = useState<AgentToken[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const [name, setName] = useState("waley");
  const [scopes, setScopes] = useState<string[]>(SCOPES.map((s) => s.key));
  const [expiry, setExpiry] = useState("365");
  const [creating, setCreating] = useState(false);
  const [freshToken, setFreshToken] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [revokeTarget, setRevokeTarget] = useState<AgentToken | null>(null);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    apiFetch("/api/admin/agent-tokens", { token })
      .then(async (res) => {
        if (!res.ok) throw new Error("Couldn't load agent tokens.");
        const data = (await res.json()) as { tokens?: AgentToken[] };
        if (!cancelled) {
          setTokens(Array.isArray(data.tokens) ? data.tokens : []);
          setError(null);
        }
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, [token, nonce]);

  async function create() {
    if (!token || creating) return;
    if (!name.trim() || scopes.length === 0) {
      toast("error", "Give it a name and at least one scope.");
      return;
    }
    setCreating(true);
    try {
      const res = await apiFetch("/api/admin/agent-tokens", {
        method: "POST",
        token,
        body: {
          name: name.trim(),
          scopes,
          ...(expiry === "never" ? {} : { expiresInDays: Number(expiry) }),
        },
      });
      const data = (await res.json().catch(() => ({}))) as { token?: string; message?: string };
      if (!res.ok || !data.token) throw new Error(data.message || "Couldn't create token.");
      setFreshToken(data.token);
      setCopied(false);
      setNonce((n) => n + 1);
    } catch (err) {
      toast("error", err instanceof Error ? err.message : "Couldn't create token.");
    } finally {
      setCreating(false);
    }
  }

  async function revoke(t: AgentToken) {
    if (!token) return;
    try {
      const res = await apiFetch(`/api/admin/agent-tokens/${t.id}`, { method: "DELETE", token });
      if (!res.ok) throw new Error("Couldn't revoke token.");
      toast("success", `Token “${t.name}” revoked.`);
      setNonce((n) => n + 1);
    } catch (err) {
      toast("error", err instanceof Error ? err.message : "Couldn't revoke token.");
    } finally {
      setRevokeTarget(null);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div className="card" style={{ padding: 18, display: "flex", flexDirection: "column", gap: 12 }}>
        <h2 className="section-title" style={{ margin: 0 }}>
          <IconKey size={18} stroke={2} aria-hidden="true" /> New agent token
        </h2>
        <p className="field-hint" style={{ margin: 0 }}>
          For waley to manage items, settings and reports. Money approvals, bans, broadcasts and
          token management are never reachable with an agent token. Every action is audit-logged
          under the token name.
        </p>
        <label className="field-label" htmlFor="agent-token-name">Name</label>
        <input
          id="agent-token-name"
          className="input"
          value={name}
          maxLength={80}
          onChange={(e) => setName(e.target.value)}
        />
        {SCOPES.map((s) => (
          <label key={s.key} style={{ display: "flex", gap: 10, alignItems: "flex-start", minHeight: 44, cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={scopes.includes(s.key)}
              onChange={(e) =>
                setScopes((prev) => (e.target.checked ? [...prev, s.key] : prev.filter((k) => k !== s.key)))
              }
              style={{ width: 20, height: 20, marginTop: 2 }}
            />
            <span>
              <strong>{s.label}</strong> <span className="pill pill-muted">{s.key}</span>
              <br />
              <span className="field-hint">{s.hint}</span>
            </span>
          </label>
        ))}
        <label className="field-label" htmlFor="agent-token-expiry">Expires</label>
        <select id="agent-token-expiry" className="input" value={expiry} onChange={(e) => setExpiry(e.target.value)}>
          <option value="30">30 days</option>
          <option value="90">90 days</option>
          <option value="365">365 days</option>
          <option value="never">Never</option>
        </select>
        <button className="btn btn-gold" onClick={create} disabled={creating} style={{ minHeight: 48 }}>
          {creating ? "Creating…" : "Create token"}
        </button>
        {freshToken && (
          <div className="alert-error" role="alert" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <strong>Copy it now — it won't be shown again.</strong>
            <code style={{ wordBreak: "break-all", fontSize: 13 }}>{freshToken}</code>
            <button
              className="btn"
              style={{ minHeight: 44, alignSelf: "flex-start" }}
              onClick={() => {
                void navigator.clipboard?.writeText(freshToken).then(() => setCopied(true)).catch(() => undefined);
              }}
            >
              {copied ? <IconCheck size={16} aria-hidden="true" /> : <IconCopy size={16} aria-hidden="true" />}
              {copied ? "Copied" : "Copy token"}
            </button>
          </div>
        )}
      </div>

      {error && tokens === null && (
        <div className="alert-error" role="alert" style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "center" }}>
          <span>{error}</span>
          <button className="btn" onClick={() => setNonce((n) => n + 1)}>Retry</button>
        </div>
      )}
      {tokens === null && !error && (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }} role="status" aria-label="Loading tokens">
          {[0, 1].map((i) => <div key={i} className="skeleton" style={{ height: 84 }} />)}
        </div>
      )}
      {tokens !== null && tokens.length === 0 && (
        <div className="empty-state">
          <IconKey size={30} stroke={1.5} style={{ marginBottom: 8 }} />
          <p style={{ margin: 0, fontSize: 14 }}>No agent tokens yet.</p>
        </div>
      )}
      {tokens?.map((t) => (
        <div key={t.id} className="card" style={{ padding: 16, display: "flex", flexDirection: "column", gap: 8, opacity: t.revokedAt ? 0.6 : 1 }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
            <strong>{t.name}</strong>
            {t.revokedAt ? <span className="pill pill-coral">Revoked</span> : <span className="pill pill-teal">Active</span>}
          </div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {t.scopes.map((s) => <span key={s} className="pill pill-muted">{s}</span>)}
          </div>
          <p className="field-hint" style={{ margin: 0 }}>
            Created {fmt(t.createdAt)} · Expires {t.expiresAt ? fmt(t.expiresAt) : "never"} · Last used {fmt(t.lastUsedAt)}
          </p>
          {!t.revokedAt && (
            <button className="btn btn-danger-ghost" style={{ minHeight: 44, alignSelf: "flex-start" }} onClick={() => setRevokeTarget(t)}>
              Revoke
            </button>
          )}
        </div>
      ))}

      {revokeTarget && (
        <ConfirmDialog
          request={{
            title: `Revoke “${revokeTarget.name}”?`,
            body: "The token stops working immediately. Anything using it will need a new one.",
            confirmLabel: "Revoke token",
            danger: true,
          }}
          onCancel={() => setRevokeTarget(null)}
          onConfirm={() => void revoke(revokeTarget)}
        />
      )}
    </div>
  );
}
