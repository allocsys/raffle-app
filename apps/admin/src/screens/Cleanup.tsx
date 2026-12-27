import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@/lib/auth";
import { fetchCleanup, runCleanup, type CleanupSection } from "@/lib/cleanup";
import { useToast } from "@/components/feedback";

export function Cleanup() {
  const { token } = useAuth();
  const toast = useToast();
  const [sections, setSections] = useState<CleanupSection[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    if (!token) return;
    fetchCleanup(token)
      .then((r) => setSections(r.enabled ? r.sections : []))
      .catch((err: Error) => toast("error", err.message));
  }, [token, toast]);

  useEffect(load, [load]);

  // Sections pulled in by a checked one are checked too, and locked.
  const required = new Set<string>();
  const visit = (key: string) =>
    sections.find((s) => s.key === key)?.requires.forEach((r) => {
      if (required.has(r)) return;
      required.add(r);
      visit(r);
    });
  picked.forEach(visit);
  const selected = sections.filter((s) => picked.includes(s.key) || required.has(s.key));
  const ready = selected.length > 0 && password !== "" && confirm === "DELETE" && !busy;

  async function run() {
    if (!token || !ready) return;
    setBusy(true);
    try {
      await runCleanup(token, picked, password);
      toast("success", "Selected data deleted.");
      setPicked([]);
      setPassword("");
      setConfirm("");
      load();
    } catch (err) {
      toast("error", err instanceof Error ? err.message : "Couldn't clean up the database.");
    } finally {
      setBusy(false);
    }
  }

  if (sections.length === 0) return null;

  return (
    <section className="card" style={{ padding: 18 }} aria-label="Database cleanup">
      <h2 className="section-title" style={{ marginBottom: 6 }}>Database cleanup</h2>
      <p style={{ marginTop: 0 }}>
        Permanently deletes the checked data. Admin accounts and settings are kept. Download a backup first.
      </p>
      <label style={{ display: "flex", gap: 8, marginBottom: 12, fontWeight: 600 }}>
        <input
          type="checkbox"
          checked={selected.length === sections.length}
          onChange={(e) => setPicked(e.target.checked ? sections.map((s) => s.key) : [])}
        />
        Select all
      </label>
      {sections.map((s) => (
        <label key={s.key} style={{ display: "flex", gap: 8, marginBottom: 10 }}>
          <input
            type="checkbox"
            aria-label={s.label}
            checked={picked.includes(s.key) || required.has(s.key)}
            disabled={required.has(s.key)}
            onChange={(e) =>
              setPicked((p) => (e.target.checked ? [...p, s.key] : p.filter((k) => k !== s.key)))
            }
          />
          <span>
            <strong>{s.label}</strong> ({s.count} rows)
            <br />
            <span style={{ fontSize: 12.5, color: "var(--text-muted)" }}>{s.description}</span>
          </span>
        </label>
      ))}
      <input
        type="password"
        className="input"
        aria-label="Password for cleanup"
        placeholder="Current password"
        autoComplete="current-password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        style={{ marginBottom: 10 }}
      />
      <input
        className="input"
        aria-label="Type DELETE to confirm"
        placeholder="Type DELETE to confirm"
        value={confirm}
        onChange={(e) => setConfirm(e.target.value)}
        style={{ marginBottom: 10 }}
      />
      <button type="button" className="btn btn-gold" disabled={!ready} onClick={() => void run()}>
        {busy ? "Deleting…" : "Delete selected"}
      </button>
    </section>
  );
}
