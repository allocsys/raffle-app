// Admin review queues for the manual flows: top-up receipts, withdrawals,
// and optional KYC submissions. Approve/reject only -- money movement itself
// happens outside the app and is recorded by the backend on approval.
// 27 Dec 2026: kind/status/search filters, bulk select + bulk approve/reject,
// in-app confirm dialog (amount/reason inputs) and toasts instead of
// window.confirm/prompt.

import { useCallback, useEffect, useMemo, useState } from "react";
import { IconRefresh, IconSearch } from "@tabler/icons-react";
import { useAuth } from "@/lib/auth";
import {
  fetchReviewQueue,
  isRialReviewItem,
  reviewAction,
  rialUsdAtLockedRate,
  type ReviewItem,
  type ReviewKind,
} from "@/lib/reviewsApi";
import { ConfirmDialog, useToast, type ConfirmRequest } from "@/components/feedback";

const SECTIONS: Array<{ kind: ReviewKind; title: string; empty: string }> = [
  { kind: "topups", title: "Manual top-up receipts", empty: "No top-up requests." },
  { kind: "withdrawals", title: "Withdrawal requests", empty: "No withdrawal requests." },
  { kind: "kyc", title: "KYC submissions (optional)", empty: "No KYC submissions." },
];

type PendingAction =
  | { type: "single"; kind: ReviewKind; item: ReviewItem; action: "approve" | "reject" }
  | { type: "bulk"; kind: ReviewKind; items: ReviewItem[]; action: "approve" | "reject" };

export function Reviews() {
  const { token } = useAuth();
  const toast = useToast();
  const [queues, setQueues] = useState<Record<ReviewKind, ReviewItem[]>>({
    topups: [],
    withdrawals: [],
    kyc: [],
  });
  const [errors, setErrors] = useState<Partial<Record<ReviewKind, string>>>({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [kindFilter, setKindFilter] = useState<"all" | ReviewKind>("all");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [pending, setPending] = useState<PendingAction | null>(null);

  const load = useCallback(async (background = false) => {
    if (!token) return;
    if (!background) setLoading(true);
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
    // Prune selection to items still queued (background polls must not
    // wipe an in-progress bulk selection).
    setSelected((prev) => {
      const alive = new Set(Object.values(nextQueues).flat().map((i) => i.id));
      return new Set([...prev].filter((id) => alive.has(id)));
    });
    setLoading(false);
  }, [token]);

  useEffect(() => {
    void load();
    // Light polling + focus refetch (item 28); queues are never TTL-cached,
    // and background loads don't flip the skeleton on.
    const refresh = () => {
      if (document.visibilityState === "visible") void load(true);
    };
    const interval = setInterval(refresh, 60_000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(interval);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [load]);

  const matchesSearch = useCallback(
    (item: ReviewItem) => {
      const q = search.trim().toLowerCase();
      if (!q) return true;
      return [
        item.userLabel, item.method, item.currency, item.receiptReference, item.destination,
        item.status, item.id,
        item.amountRial != null ? String(item.amountRial) : undefined,
        item.amountToman != null ? String(item.amountToman) : undefined,
      ]
        .filter(Boolean)
        .some((field) => String(field).toLowerCase().includes(q));
    },
    [search],
  );

  const visibleSections = useMemo(
    () => SECTIONS.filter(({ kind }) => kindFilter === "all" || kindFilter === kind),
    [kindFilter],
  );

  const totalPending = SECTIONS.reduce(
    (sum, { kind }) => sum + queues[kind].filter((i) => i.status === "pending").length,
    0,
  );

  function toggleSelected(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function runPending(values: { note?: string; amountUsd?: number }) {
    if (!token || !pending || busy) return;
    setBusy(true);
    const items = pending.type === "single" ? [pending.item] : pending.items;
    let succeeded = 0;
    const failures: string[] = [];
    for (const item of items) {
      try {
        // Bulk top-up approval credits each request's own stated amount
        // unless the admin entered an override for a single item. For a
        // rial top-up the override edits the rial amount; the USD credit
        // is recalculated at the rate locked on submission.
        let amount: number | undefined;
        let amountRial: number | undefined;
        if (pending.action === "approve" && pending.kind === "topups") {
          if (isRialReviewItem(item)) {
            amountRial =
              pending.type === "single" && values.amountUsd != null
                ? values.amountUsd
                : item.amountRial;
            amount =
              amountRial != null
                ? rialUsdAtLockedRate(amountRial, item.lockedRateTomanPerUsd)
                : item.amountUsd;
            if (amount != null && !Number.isFinite(amount)) amount = item.amountUsd;
          } else {
            amount = values.amountUsd ?? item.amountUsd;
          }
        }
        await reviewAction(
          token, pending.kind, item.id, pending.action, values.note, amount, amountRial,
        );
        succeeded += 1;
      } catch (err) {
        failures.push(err instanceof Error ? err.message : "Action failed.");
      }
    }
    setBusy(false);
    setPending(null);
    if (succeeded > 0) {
      toast(
        "success",
        `${pending.action === "approve" ? "Approved" : "Rejected"} ${succeeded} ${pending.kind.slice(0, -1)} request${succeeded === 1 ? "" : "s"}.`,
      );
    }
    if (failures.length > 0) toast("error", failures[0]);
    await load();
  }

  function confirmRequest(): ConfirmRequest | null {
    if (!pending) return null;
    const count = pending.type === "single" ? 1 : pending.items.length;
    const noun = `${pending.kind.slice(0, -1)} request${count === 1 ? "" : "s"}`;
    if (pending.action === "reject") {
      return {
        title: `Reject ${count} ${noun}?`,
        body: "The user will see the reason you enter. This cannot be undone from here.",
        confirmLabel: "Reject",
        danger: true,
        inputLabel: "Rejection reason (shown to the user, optional)",
        inputPlaceholder: "e.g. Receipt could not be verified",
      };
    }
    return {
      title: `Approve ${count} ${noun}?`,
      body:
        pending.kind === "topups"
          ? count === 1
            ? "The credited amount is added to the user's wallet balance."
            : "Each request is credited at its own stated amount."
          : pending.kind === "withdrawals"
            ? "Marking paid records that the payout was sent outside the app."
            : "The user will be marked as verified.",
      confirmLabel: "Approve",
      amountLabel:
        pending.kind === "topups" && pending.type === "single"
          ? isRialReviewItem(pending.item)
            ? `Credited amount (toman x10) — USD recalculated at locked rate${
                pending.item.lockedRateTomanPerUsd != null
                  ? ` 1 USD = ${pending.item.lockedRateTomanPerUsd.toLocaleString("en-US")} toman`
                  : ""
              }`
            : "Credited amount (USD)"
          : undefined,
      amountInitial:
        pending.type === "single"
          ? isRialReviewItem(pending.item) && pending.item.amountRial != null
            ? String(pending.item.amountRial)
            : pending.item.amountUsd != null
              ? String(pending.item.amountUsd)
              : undefined
          : undefined,
      inputLabel: "Note (optional)",
    };
  }

  if (loading && totalPending === 0 && Object.values(queues).every((q) => q.length === 0)) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }} role="status" aria-label="Loading review queues">
        {[0, 1, 2].map((i) => (
          <div key={i} className="skeleton" style={{ height: 96 }} />
        ))}
      </div>
    );
  }

  const request = confirmRequest();

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <div className="page-head">
        <div>
          <h1 className="page-title">Reviews</h1>
          <p className="page-sub">
            {totalPending === 0
              ? "All caught up — no requests waiting."
              : `${totalPending} request${totalPending === 1 ? "" : "s"} waiting. Money moves outside the app; approving records it.`}
          </p>
        </div>
        <button onClick={() => void load()} className="btn">
          <IconRefresh size={16} /> Refresh
        </button>
      </div>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
        <div style={{ display: "flex", gap: 6 }} role="tablist" aria-label="Queue filter">
          {[{ key: "all" as const, label: `All (${totalPending} pending)` }, ...SECTIONS.map((s) => ({
            key: s.kind,
            label: `${s.title.split(" ")[0] === "Manual" ? "Top-ups" : s.title.split(" ")[0]} (${queues[s.kind].filter((i) => i.status === "pending").length})`,
          }))].map((tab) => (
            <button
              key={tab.key}
              role="tab"
              aria-selected={kindFilter === tab.key}
              onClick={() => setKindFilter(tab.key)}
              className="chip"
            >
              {tab.label}
            </button>
          ))}
        </div>
        <label style={{ position: "relative", flex: 1, minWidth: 200 }}>
          <IconSearch
            size={16}
            color="var(--text-muted)"
            style={{ position: "absolute", insetInlineStart: 12, top: "50%", transform: "translateY(-50%)" }}
          />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search user, receipt, destination…"
            aria-label="Search review queues"
            className="input"
            style={{ borderRadius: 999, paddingInlineStart: 38 }}
          />
        </label>
      </div>

      {visibleSections.map(({ kind, title, empty }) => {
        const items = queues[kind].filter(matchesSearch);
        const pendingItems = items.filter((i) => i.status === "pending");
        const selectedHere = pendingItems.filter((i) => selected.has(i.id));
        return (
          <section key={kind}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8, gap: 10, flexWrap: "wrap" }}>
              <h2 style={{ fontSize: 16, fontWeight: 700, margin: 0, display: "flex", alignItems: "center", gap: 8 }}>
                {title}
                {pendingItems.length > 0 && <span className="pill pill-gold">{pendingItems.length} pending</span>}
              </h2>
              {pendingItems.length > 1 && (
                <button
                  className="btn btn-ghost"
                  onClick={() =>
                    setSelected((prev) => {
                      const next = new Set(prev);
                      const allSelected = pendingItems.every((i) => next.has(i.id));
                      pendingItems.forEach((i) => (allSelected ? next.delete(i.id) : next.add(i.id)));
                      return next;
                    })
                  }
                >
                  {pendingItems.every((i) => selected.has(i.id)) ? "Clear selection" : "Select all pending"}
                </button>
              )}
              {selectedHere.length > 0 && (
                <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>{selectedHere.length} selected</span>
                  <button
                    className="btn btn-teal"
                    onClick={() => setPending({ type: "bulk", kind, items: selectedHere, action: "approve" })}
                  >
                    Approve selected
                  </button>
                  <button
                    className="btn btn-danger-ghost"
                    onClick={() => setPending({ type: "bulk", kind, items: selectedHere, action: "reject" })}
                  >
                    Reject selected
                  </button>
                </div>
              )}
            </div>
            {errors[kind] ? (
              <div className="alert-error" role="alert" style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
                <span>{errors[kind]}</span>
                <button onClick={() => void load()} className="btn">Retry</button>
              </div>
            ) : items.length === 0 ? (
              <div className="empty-state" style={{ padding: "28px 20px" }}>
                <p style={{ margin: 0, fontSize: 14 }}>{search ? "No requests match your search." : empty}</p>
              </div>
            ) : (
              <div className="row-list">
                {items.map((item) => (
                  <div
                    key={item.id}
                    className="row-item"
                    style={{
                      display: "flex",
                      gap: 12,
                      background: selected.has(item.id) ? "var(--bg-accent)" : undefined,
                    }}
                  >
                    {item.status === "pending" && (
                      <input
                        type="checkbox"
                        checked={selected.has(item.id)}
                        onChange={() => toggleSelected(item.id)}
                        aria-label={`Select request ${item.id}`}
                        style={{ width: 22, height: 22, marginTop: 2, flexShrink: 0, accentColor: "var(--gold-bright)" }}
                      />
                    )}
                    <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 6, minWidth: 0 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
                        <span style={{ fontSize: 16, fontWeight: 700 }}>
                          {isRialReviewItem(item) && item.amountToman != null
                            ? `${item.amountToman.toLocaleString("en-US")} toman${item.amountUsd !== undefined ? ` · $${item.amountUsd.toFixed(2)}` : ""}`
                            : item.amountUsd !== undefined
                              ? `$${item.amountUsd.toFixed(2)}`
                              : "Verification"}
                          {item.userLabel ? ` · ${item.userLabel}` : ""}
                        </span>
                        <span className={`pill ${item.status === "pending" ? "pill-gold" : item.status === "rejected" ? "pill-coral" : "pill-teal"}`}>
                          {item.status}
                        </span>
                      </div>
                      <div style={{ fontSize: 12.5, color: "var(--text-secondary)", display: "flex", flexDirection: "column", gap: 2, wordBreak: "break-word", lineHeight: 1.55 }}>
                        {item.method && <span>Method: {item.method}</span>}
                        {isRialReviewItem(item) && item.lockedRateTomanPerUsd != null && (
                          <span>
                            Locked rate: 1 USD ={" "}
                            {item.lockedRateTomanPerUsd.toLocaleString("en-US")} toman
                            {item.amountUsd !== undefined &&
                              ` · USD ${kind === "topups" ? "credit" : "held"}: $${item.amountUsd.toFixed(2)}`}
                          </span>
                        )}
                        {item.receiptReference && <span>Receipt: {item.receiptReference}</span>}
                        {item.receiptUrl?.startsWith("https://") && (
                          <a href={item.receiptUrl} target="_blank" rel="noopener noreferrer">
                            Open receipt
                          </a>
                        )}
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
                            disabled={busy}
                            onClick={() => setPending({ type: "single", kind, item, action: "approve" })}
                            className="btn btn-teal"
                          >
                            Approve
                          </button>
                          <button
                            disabled={busy}
                            onClick={() => setPending({ type: "single", kind, item, action: "reject" })}
                            className="btn btn-danger-ghost"
                          >
                            Reject
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        );
      })}

      {pending && request && (
        <ConfirmDialog
          request={request}
          busy={busy}
          onCancel={() => setPending(null)}
          onConfirm={(values) => void runPending(values)}
        />
      )}
    </div>
  );
}

