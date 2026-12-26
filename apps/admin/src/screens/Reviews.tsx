// Admin review queues for the manual flows: top-up receipts, withdrawals,
// and optional KYC submissions. Approve/reject only -- money movement itself
// happens outside the app and is recorded by the backend on approval.

import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@/lib/auth";
import {
  fetchReviewQueue,
  reviewAction,
  type ReviewItem,
  type ReviewKind,
} from "@/lib/reviewsApi";

const SECTIONS: Array<{ kind: ReviewKind; title: string; empty: string }> = [
  { kind: "topups", title: "Manual top-up receipts", empty: "No top-up requests." },
  { kind: "withdrawals", title: "Withdrawal requests", empty: "No withdrawal requests." },
  { kind: "kyc", title: "KYC submissions (optional)", empty: "No KYC submissions." },
];

export function Reviews() {
  const { token } = useAuth();
  const [queues, setQueues] = useState<Record<ReviewKind, ReviewItem[]>>({
    topups: [],
    withdrawals: [],
    kyc: [],
  });
  const [errors, setErrors] = useState<Partial<Record<ReviewKind, string>>>({});
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    const results = await Promise.allSettled(
      SECTIONS.map(async ({ kind }) => [kind, await fetchReviewQueue(token, kind)] as const),
    );
    const nextQueues = { topups: [], withdrawals: [], kyc: [] } as Record<ReviewKind, ReviewItem[]>;
    const nextErrors: Partial<Record<ReviewKind, string>> = {};
    results.forEach((result, i) => {
      const kind = SECTIONS[i].kind;
      if (result.status === "fulfilled") nextQueues[kind] = result.value[1];
      else nextErrors[kind] = result.reason instanceof Error ? result.reason.message : "Couldn't load.";
    });
    setQueues(nextQueues);
    setErrors(nextErrors);
    setLoading(false);
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  async function act(kind: ReviewKind, item: ReviewItem, action: "approve" | "reject") {
    if (!token || busyId) return;
    const verb = action === "approve" ? "Approve" : "Reject";
    if (!window.confirm(`${verb} this ${kind.slice(0, -1)} request?`)) return;
    let note: string | undefined;
    let amountUsd: number | undefined;
    if (action === "reject") {
      note = window.prompt("Rejection reason (shown to the user, optional):") ?? undefined;
    }
    if (action === "approve" && kind === "topups") {
      const entered = window.prompt(
        "Credited amount (USD):",
        item.amountUsd != null ? String(item.amountUsd) : "",
      );
      if (entered === null) return;
      amountUsd = Number(entered);
      if (!Number.isFinite(amountUsd) || amountUsd <= 0) {
        setActionError("Credited amount must be a positive number.");
        return;
      }
    }
    setBusyId(item.id);
    setActionError(null);
    try {
      await reviewAction(token, kind, item.id, action, note, amountUsd);
      await load();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : `Couldn't ${action} this item.`);
    } finally {
      setBusyId(null);
    }
  }

  if (loading) {
    return <p style={{ fontSize: 13, color: "var(--text-secondary)" }}>Loading review queues…</p>;
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
      {actionError && <p style={{ fontSize: 13, color: "var(--danger)", margin: 0 }}>{actionError}</p>}
      {SECTIONS.map(({ kind, title, empty }) => (
        <section key={kind}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
            <p style={{ fontSize: 13, color: "var(--text-secondary)", margin: 0 }}>
              {title}
              {queues[kind].some((i) => i.status === "pending") &&
                ` (${queues[kind].filter((i) => i.status === "pending").length} pending)`}
            </p>
            <button onClick={() => void load()} style={smallButtonStyle}>
              Refresh
            </button>
          </div>
          {errors[kind] ? (
            <p style={{ fontSize: 13, color: "var(--danger)", margin: 0 }}>{errors[kind]}</p>
          ) : queues[kind].length === 0 ? (
            <p style={{ fontSize: 13, color: "var(--text-muted)", margin: 0 }}>{empty}</p>
          ) : (
            <div style={{ border: "1px solid var(--border)", borderRadius: "var(--radius-sm)", overflow: "hidden" }}>
              {queues[kind].map((item, i) => (
                <div
                  key={item.id}
                  style={{
                    borderTop: i === 0 ? "none" : "1px solid var(--border)",
                    padding: "12px 14px",
                    display: "flex",
                    flexDirection: "column",
                    gap: 6,
                    background: "var(--surface-2)",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
                    <span style={{ fontSize: 14, fontWeight: 500 }}>
                      {item.amountUsd !== undefined ? `$${item.amountUsd.toFixed(2)}` : "Verification"}
                      {item.userLabel ? ` · ${item.userLabel}` : ""}
                    </span>
                    <span style={{ fontSize: 12, color: "var(--text-muted)" }}>{item.status}</span>
                  </div>
                  <div style={{ fontSize: 12, color: "var(--text-muted)", display: "flex", flexDirection: "column", gap: 2 }}>
                    {item.method && <span>Method: {item.method}</span>}
                    {item.receiptReference && <span>Receipt: {item.receiptReference}</span>}
                    {item.destination && <span>Destination: {item.destination}</span>}
                    {item.dateOfBirth && <span>Date of birth: {item.dateOfBirth}</span>}
                    {item.idType && <span>ID type: {item.idType}</span>}
                    {item.documentReference && <span>Document: {item.documentReference}</span>}
                    {item.note && <span>Note: {item.note}</span>}
                    {item.createdAt && <span>Submitted: {String(item.createdAt)}</span>}
                  </div>
                  {item.status === "pending" && (
                    <div style={{ display: "flex", gap: 8 }}>
                      <button
                        disabled={busyId === item.id}
                        onClick={() => void act(kind, item, "approve")}
                        style={{ ...smallButtonStyle, background: "var(--accent)", color: "#fff", border: "none" }}
                      >
                        Approve
                      </button>
                      <button
                        disabled={busyId === item.id}
                        onClick={() => void act(kind, item, "reject")}
                        style={{ ...smallButtonStyle, color: "var(--danger)" }}
                      >
                        Reject
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      ))}
    </div>
  );
}

const smallButtonStyle: React.CSSProperties = {
  background: "none",
  border: "1px solid var(--border)",
  borderRadius: "var(--radius-sm)",
  padding: "6px 12px",
  fontSize: 13,
  fontWeight: 500,
  cursor: "pointer",
  color: "var(--text-primary)",
};
