// Raffle Hub P3: sponsored campaign queue (Reviews > Campaigns). Review
// requests, then confirm escrow receipts before a campaign goes live —
// no escrow, no campaign. Quote line uses backend figures when sent,
// otherwise derives them from the prize (threshold = prize / ticket
// price; see lib/sponsorAdmin.ts) and marks them with ≈.
// Graceful empty state while the backend route does not exist yet.
import { mediaUrl } from "@/lib/apiBase";
import { useCallback, useEffect, useMemo, useState } from "react";
import { IconAlertTriangle, IconCash, IconCheck, IconPhoto, IconRefresh, IconSearch, IconTicket, IconX } from "@tabler/icons-react";
import { useAuth } from "@/lib/auth";
import { badgeText, formatCount, formatUsd } from "@/lib/charts";
import {
  campaignAction,
  campaignStatusPill,
  CAMPAIGN_STATUS_LABELS,
  escrowStatusPill,
  ESCROW_STATUS_LABELS,
  fetchCampaigns,
  filterCampaigns,
  resolveCampaignQuote,
  type Campaign,
  type CampaignAction,
  type CampaignStatus,
} from "@/lib/sponsorAdmin";
import { ConfirmDialog, useToast, type ConfirmRequest } from "@/components/feedback";

const FILTERS: Array<{ key: CampaignStatus | "all"; label: string }> = [
  { key: "all", label: "All" },
  { key: "pending_review", label: "Pending review" },
  { key: "awaiting_escrow", label: "Awaiting escrow" },
  { key: "live", label: "Live" },
  { key: "paused", label: "Paused" },
  { key: "cancelled", label: "Cancelled" },
  { key: "rejected", label: "Rejected" },
  { key: "completed", label: "Completed" },
  { key: "voided", label: "Voided" },
];

interface PendingAction {
  campaign: Campaign;
  action: CampaignAction;
}

export function Campaigns() {
  const { token } = useAuth();
  const toast = useToast();
  const [campaigns, setCampaigns] = useState<Campaign[] | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<CampaignStatus | "all">("all");
  const [search, setSearch] = useState("");
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  // True once a fetch has succeeded: a later refresh failure keeps the list
  // (banner only), while a first-load failure gets a full error state —
  // never the misleading "no campaigns yet" empty state.
  const [hasLoaded, setHasLoaded] = useState(false);

  const load = useCallback(async () => {
    if (!token) return;
    setRefreshing(true);
    try {
      const result = await fetchCampaigns(token);
      setCampaigns(result.items);
      setUnavailable(result.unavailable);
      setError(null);
      setHasLoaded(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't load campaigns.");
      setCampaigns((prev) => prev ?? []);
    } finally {
      setRefreshing(false);
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  const visible = useMemo(
    () => filterCampaigns(campaigns ?? [], filter, search),
    [campaigns, filter, search],
  );
  const reviewCount = (campaigns ?? []).filter((c) => c.status === "pending_review").length;
  // Only submitted receipts need an admin; unpaid ones are the sponsor's turn.
  const escrowCount = (campaigns ?? []).filter(
    (c) => c.status === "awaiting_escrow" && c.escrowStatus === "submitted",
  ).length;
  const pendingCount = reviewCount + escrowCount;

  async function runPending(note?: string) {
    if (!token || !pending || busy) return;
    setBusy(true);
    const { campaign, action } = pending;
    try {
      const updated = await campaignAction(token, campaign.id, action, note);
      // The reload below is the source of truth; merge the response meanwhile.
      if (updated) {
        setCampaigns((prev) =>
          (prev ?? []).map((c) => (c.id === campaign.id ? { ...c, ...updated, title: c.title } : c)),
        );
      }
      const done: Record<CampaignAction, string> = {
        approve: "approved — waiting on sponsor escrow",
        reject: "rejected",
        "confirm-escrow": "escrow confirmed — it can go live",
        "reject-escrow": "receipt rejected — the sponsor can submit again",
        end: "ending now",
        void: "voided and buyers refunded",
        "release-share": "held money released",
      };
      toast("success", `"${campaign.title}": ${done[action]}.`);
      setPending(null);
      void load();
    } catch (err) {
      toast("error", err instanceof Error ? err.message : "Couldn't update this campaign.");
      setPending(null);
    } finally {
      setBusy(false);
    }
  }

  function confirmRequest(): ConfirmRequest | null {
    if (!pending) return null;
    const { campaign, action } = pending;
    const quote = resolveCampaignQuote(campaign);
    if (action === "approve") {
      return {
        title: `Approve "${campaign.title}"?`,
        body:
          `Economics lock at approval${quote ? `: ${formatCount(quote.ticketCount)} tickets, draw threshold ${formatCount(quote.thresholdTickets)}, escrow due ${formatUsd(quote.escrowDueUsd)}` : ""}. ` +
          "The sponsor then deposits escrow; the campaign only goes live once you confirm the receipt.",
        confirmLabel: "Approve campaign",
        inputLabel: "Note (optional)",
      };
    }
    if (action === "reject-escrow") {
      return {
        title: `Reject the receipt for "${campaign.title}"?`,
        body: "Use this for a fake or wrong receipt. The campaign stays approved and the sponsor can submit again.",
        confirmLabel: "Reject receipt",
        danger: true,
        inputLabel: "Reason (shown to the sponsor)",
        inputRequired: true,
      };
    }
    if (action === "end") {
      return {
        title: `End "${campaign.title}" now?`,
        body: "Sales close now. It draws if enough tickets sold, otherwise buyers are refunded.",
        confirmLabel: "End now",
        danger: true,
        inputLabel: "Note (optional)",
      };
    }
    if (action === "void") {
      return {
        title: `Void "${campaign.title}"?`,
        body: "All buyers are refunded and the sponsor's escrow is held until you release it. This cannot be undone.",
        confirmLabel: "Void campaign",
        danger: true,
        inputLabel: "Reason (shown to the sponsor)",
        inputRequired: true,
      };
    }
    if (action === "release-share") {
      return {
        title: `Release held money for "${campaign.title}"?`,
        body: "Credits the sponsor's held reimbursement and share to their balance. This cannot be undone.",
        confirmLabel: "Release",
        danger: true,
      };
    }
    if (action === "reject") {
      return {
        title: `Reject "${campaign.title}"?`,
        body: "The sponsor will see the reason you enter.",
        confirmLabel: "Reject",
        danger: true,
        inputLabel: "Rejection reason (shown to the sponsor)",
        inputRequired: true,
        inputPlaceholder: "e.g. Prize description needs more detail",
      };
    }
    const amount = campaign.escrowAmountUsd ?? quote?.escrowDueUsd;
    return {
      title: `Confirm escrow for "${campaign.title}"?`,
      body:
        `Escrow amount: ${amount !== undefined ? formatUsd(amount) : "not stated by backend"}. ` +
        `Receipt reference: ${campaign.escrowReceiptRef ?? "none on file — check with the sponsor before confirming"}. ` +
        "Confirming locks the escrow and lets the campaign go live. Only confirm money you have actually received.",
      confirmLabel: "Confirm escrow received",
      inputLabel: "Note (optional)",
    };
  }

  const request = confirmRequest();

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div className="page-head">
        <div>
          <div className="queue-title-row">
            <h1 className="page-title">Campaigns</h1>
            {/* Reserved slot: the pending badge loading in/out never shifts the header. */}
            <span className="queue-pending-slot">
              {badgeText(pendingCount) && (
                <span
                  className="pill pill-gold"
                  aria-label={`${pendingCount} pending: ${reviewCount} to review, ${escrowCount} awaiting escrow`}
                >
                  {badgeText(pendingCount)} pending
                </span>
              )}
            </span>
          </div>
          <p className="page-sub">
            {unavailable
              ? "Sponsored raffle requests and escrow receipts."
              : reviewCount + escrowCount > 0
                ? `${reviewCount} to review · ${escrowCount} awaiting escrow.`
                : "Sponsored raffle requests and escrow receipts."}
          </p>
        </div>
        <button
          onClick={() => void load()}
          className="btn"
          aria-label="Refresh campaigns"
          aria-busy={refreshing}
          disabled={refreshing}
        >
          <IconRefresh size={16} aria-hidden="true" className={refreshing ? "icon-spin" : undefined} /> Refresh
        </button>
      </div>

      {campaigns === null ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }} role="status" aria-label="Loading campaigns">
          <div className="skeleton queue-filter-skeleton" />
          {[0, 1, 2].map((i) => <div key={i} className="skeleton" style={{ height: 148 }} />)}
        </div>
      ) : unavailable ? (
        <div className="empty-state queue-empty" role="status">
          <IconTicket size={30} stroke={1.5} style={{ marginBottom: 8 }} aria-hidden="true" />
          <p style={{ margin: "0 0 6px", fontSize: 14, fontWeight: 700 }}>Campaign queue isn't available yet</p>
          <p style={{ margin: "0 0 14px", fontSize: 13 }}>
            The backend endpoint (GET /api/admin/campaigns) hasn't landed. Requests and escrow receipts will appear here once it does.
          </p>
          <button className="btn" onClick={() => void load()} disabled={refreshing} aria-busy={refreshing}>Retry</button>
        </div>
      ) : !hasLoaded && error ? (
        <div className="empty-state queue-empty" role="alert">
          <IconAlertTriangle size={30} stroke={1.5} style={{ marginBottom: 8, color: "var(--danger-text)" }} aria-hidden="true" />
          <p style={{ margin: "0 0 6px", fontSize: 14, fontWeight: 700 }}>Couldn't load campaigns</p>
          <p style={{ margin: "0 0 14px", fontSize: 13 }}>{error}</p>
          <button className="btn" onClick={() => void load()} disabled={refreshing} aria-busy={refreshing}>Retry</button>
        </div>
      ) : (
        <>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }} role="group" aria-label="Campaign status filter">
              {FILTERS.map(({ key, label }) => {
                const count = key === "all" ? campaigns.length : campaigns.filter((c) => c.status === key).length;
                if (key !== "all" && count === 0 && filter !== key) return null;
                return (
                  <button
                    key={key}
                    className="chip"
                    aria-pressed={filter === key}
                    aria-label={`${label}, ${count} campaign${count === 1 ? "" : "s"}`}
                    onClick={() => setFilter(key)}
                  >
                    {label} ({count})
                  </button>
                );
              })}
            </div>
            <label style={{ position: "relative", flex: 1, minWidth: 200 }}>
              <IconSearch
                size={16}
                color="var(--text-muted)"
                aria-hidden="true"
                style={{ position: "absolute", insetInlineStart: 12, top: "50%", transform: "translateY(-50%)" }}
              />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                type="search"
                autoComplete="off"
                placeholder="Search title, sponsor, receipt…"
                aria-label="Search campaigns"
                className="input"
                style={{ borderRadius: 999, paddingInlineStart: 38 }}
              />
            </label>
          </div>

          {error && (
            <div className="alert-error" role="alert" style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
              <span>{error}</span>
              <button onClick={() => void load()} className="btn" disabled={refreshing} aria-busy={refreshing}>Retry</button>
            </div>
          )}
          <p className="visually-hidden" role="status">
            {visible.length} campaign{visible.length === 1 ? "" : "s"} shown
          </p>

          {visible.length === 0 ? (
            <div className="empty-state queue-empty" role="status">
              <IconTicket size={30} stroke={1.5} style={{ marginBottom: 8 }} aria-hidden="true" />
              <p style={{ margin: 0, fontSize: 14 }}>
                {search || filter !== "all"
                  ? "No campaigns match this filter."
                  : "No sponsored campaigns yet. Verified sponsors request them from the Mini App."}
              </p>
              {(search || filter !== "all") && (
                <button
                  className="btn"
                  style={{ marginTop: 14 }}
                  onClick={() => { setSearch(""); setFilter("all"); }}
                >
                  Clear search &amp; filters
                </button>
              )}
            </div>
          ) : (
            <div className="row-list">
              {visible.map((campaign) => {
                const quote = resolveCampaignQuote(campaign);
                return (
                  <div key={campaign.id} className="row-item" style={{ display: "flex", gap: 12 }}>
                    {campaign.imageUrl ? (
                      <img
                        src={mediaUrl(campaign.imageUrl)}
                        alt=""
                        width={56}
                        height={56}
                        style={{ borderRadius: "var(--radius-sm)", objectFit: "cover", flexShrink: 0 }}
                        loading="lazy"
                      />
                    ) : (
                      <span
                        aria-hidden="true"
                        style={{
                          width: 56, height: 56, borderRadius: "var(--radius-sm)", flexShrink: 0,
                          background: "var(--bg-accent)", color: "var(--gold-text)",
                          display: "flex", alignItems: "center", justifyContent: "center",
                        }}
                      >
                        <IconPhoto size={24} stroke={1.75} />
                      </span>
                    )}
                    <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 5 }}>
                      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                        <strong style={{ fontSize: 15 }}>{campaign.title}</strong>
                        <span className={`pill ${campaignStatusPill(campaign.status)}`}>
                          {CAMPAIGN_STATUS_LABELS[campaign.status]}
                        </span>
                        <span className={`pill ${escrowStatusPill(campaign.escrowStatus)}`}>
                          {ESCROW_STATUS_LABELS[campaign.escrowStatus]}
                          {campaign.escrowAmountUsd !== undefined ? ` · ${formatUsd(campaign.escrowAmountUsd)}` : ""}
                        </span>
                      </div>
                      <div style={{ fontSize: 12.5, color: "var(--text-secondary)", lineHeight: 1.55, overflowWrap: "anywhere" }}>
                        {[
                          campaign.prizeUsd !== undefined ? `Prize ${formatUsd(campaign.prizeUsd)}` : undefined,
                          campaign.durationDays !== undefined
                            ? `${campaign.durationDays} day${campaign.durationDays === 1 ? "" : "s"}`
                            : undefined,
                          campaign.sponsorTitle ??
                            (campaign.sponsorUsername ? `@${campaign.sponsorUsername}` : undefined),
                          campaign.sponsorTitle && campaign.sponsorUsername
                            ? `@${campaign.sponsorUsername}`
                            : undefined,
                          campaign.category,
                          campaign.ticketsSold !== undefined
                            ? `${formatCount(campaign.ticketsSold)} tickets sold`
                            : undefined,
                          campaign.endsAt
                            ? `ends ${new Date(campaign.endsAt).toLocaleDateString()}`
                            : undefined,
                          campaign.createdAt
                            ? `requested ${new Date(campaign.createdAt).toLocaleDateString()}`
                            : undefined,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                        {campaign.description && <div>{campaign.description}</div>}
                        {quote && (
                          <div>
                            {quote.derived ? "≈ " : ""}Quote: {formatCount(quote.ticketCount)} tickets · draw
                            threshold {formatCount(quote.thresholdTickets)} · escrow due {formatUsd(quote.escrowDueUsd)} ·
                            sellout sponsor share {formatUsd(quote.sponsorShareUsd)} / platform {formatUsd(quote.platformShareUsd)}
                          </div>
                        )}
                        {campaign.escrowReceiptRef && <div>Receipt: {campaign.escrowReceiptRef}</div>}
                        {campaign.reviewNote && <div>Note: {campaign.reviewNote}</div>}
                        {campaign.status === "awaiting_escrow" && campaign.escrowStatus === "awaiting" && (
                          <div>Waiting for the sponsor to pay and submit a receipt.</div>
                        )}
                      </div>
                      {campaign.status === "live" && campaign.endRequestedAt !== undefined && (
                        <div><span className="pill pill-gold">Sponsor asked to end</span></div>
                      )}
                      {(campaign.status === "live" || campaign.settlementStatus === "held") && (
                        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                          {campaign.status === "live" && (
                            <>
                              <button className="btn" disabled={busy} aria-label={`End ${campaign.title}`}
                                onClick={() => setPending({ campaign, action: "end" })}>
                                End now
                              </button>
                              <button className="btn btn-danger-ghost" disabled={busy} aria-label={`Void ${campaign.title}`}
                                onClick={() => setPending({ campaign, action: "void" })}>
                                <IconX size={16} aria-hidden="true" /> Void
                              </button>
                            </>
                          )}
                          {campaign.settlementStatus === "held" && (
                            <button className="btn btn-gold" disabled={busy} aria-label={`Release held money for ${campaign.title}`}
                              onClick={() => setPending({ campaign, action: "release-share" })}>
                              <IconCash size={16} aria-hidden="true" /> Release held money
                            </button>
                          )}
                        </div>
                      )}
                      {(campaign.status === "pending_review" || campaign.status === "awaiting_escrow") && (
                        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                          {campaign.status === "pending_review" && (
                            <button
                              className="btn btn-teal"
                              disabled={busy}
                              aria-label={`Approve ${campaign.title}`}
                              onClick={() => setPending({ campaign, action: "approve" })}
                            >
                              <IconCheck size={16} aria-hidden="true" /> Approve
                            </button>
                          )}
                          {campaign.status === "awaiting_escrow" && campaign.escrowStatus === "submitted" && (
                            <button
                              className="btn btn-gold"
                              disabled={busy}
                              aria-label={`Confirm escrow for ${campaign.title}`}
                              onClick={() => setPending({ campaign, action: "confirm-escrow" })}
                            >
                              <IconCash size={16} aria-hidden="true" /> Confirm escrow
                            </button>
                          )}
                          {campaign.status === "pending_review" && (
                            <button
                              className="btn btn-danger-ghost"
                              disabled={busy}
                              aria-label={`Reject ${campaign.title}`}
                              onClick={() => setPending({ campaign, action: "reject" })}
                            >
                              <IconX size={16} aria-hidden="true" /> Reject
                            </button>
                          )}
                          {campaign.status === "awaiting_escrow" && campaign.escrowStatus === "submitted" && (
                            <button
                              className="btn btn-danger-ghost"
                              disabled={busy}
                              aria-label={`Reject receipt for ${campaign.title}`}
                              onClick={() => setPending({ campaign, action: "reject-escrow" })}
                            >
                              <IconX size={16} aria-hidden="true" /> Reject receipt
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}

      {pending && request && (
        <ConfirmDialog
          request={request}
          busy={busy}
          onCancel={() => setPending(null)}
          onConfirm={({ note }) => void runPending(note)}
        />
      )}
    </div>
  );
}
