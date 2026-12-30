// Raffle Hub P3: sponsor applications queue (Reviews > Sponsors). Channel
// admins who applied to run sponsored raffles; approve verifies them,
// reject/ban carry a reason, unban reuses the ban endpoint toggle
// (lib/sponsorAdmin.ts). Graceful empty state while the backend route
// does not exist yet (404 -> unavailable).
import { mediaUrl } from "@/lib/apiBase";
import { useCallback, useEffect, useMemo, useState } from "react";
import { IconAlertTriangle, IconBan, IconCheck, IconRefresh, IconSearch, IconSpeakerphone, IconUserCheck, IconX } from "@tabler/icons-react";
import { useAuth } from "@/lib/auth";
import { badgeText, formatCount, formatUsd } from "@/lib/charts";
import {
  fetchSponsors,
  filterSponsors,
  sponsorAction,
  sponsorStatusPill,
  SPONSOR_STATUS_LABELS,
  type Sponsor,
  type SponsorAction,
  type SponsorStatus,
} from "@/lib/sponsorAdmin";
import { ConfirmDialog, useToast, type ConfirmRequest } from "@/components/feedback";

const FILTERS: Array<{ key: SponsorStatus | "all"; label: string }> = [
  { key: "all", label: "All" },
  { key: "pending", label: "Pending" },
  { key: "verified", label: "Verified" },
  { key: "rejected", label: "Rejected" },
  { key: "banned", label: "Banned" },
];

interface PendingAction {
  sponsor: Sponsor;
  action: SponsorAction;
}

export function Sponsors() {
  const { token } = useAuth();
  const toast = useToast();
  const [sponsors, setSponsors] = useState<Sponsor[] | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<SponsorStatus | "all">("all");
  const [search, setSearch] = useState("");
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  // True once a fetch has succeeded: a later refresh failure keeps the list
  // (banner only), while a first-load failure gets a full error state —
  // never the misleading "no applications yet" empty state.
  const [hasLoaded, setHasLoaded] = useState(false);

  const load = useCallback(async () => {
    if (!token) return;
    setRefreshing(true);
    try {
      const result = await fetchSponsors(token);
      setSponsors(result.items);
      setUnavailable(result.unavailable);
      setError(null);
      setHasLoaded(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't load sponsors.");
      setSponsors((prev) => prev ?? []);
    } finally {
      setRefreshing(false);
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  const visible = useMemo(
    () => filterSponsors(sponsors ?? [], filter, search),
    [sponsors, filter, search],
  );
  const pendingCount = (sponsors ?? []).filter((s) => s.status === "pending").length;

  async function runPending(note?: string) {
    if (!token || !pending || busy) return;
    setBusy(true);
    const { sponsor, action } = pending;
    try {
      const updated = await sponsorAction(token, sponsor.id, action, note);
      const nextStatus: SponsorStatus =
        action === "approve" ? "verified" : action === "reject" ? "rejected" : action === "ban" ? "banned" : "verified";
      setSponsors((prev) =>
        (prev ?? []).map((s) =>
          s.id === sponsor.id ? { ...s, ...(updated ?? {}), status: updated?.status ?? nextStatus } : s,
        ),
      );
      toast(
        "success",
        action === "approve"
          ? `${sponsor.channelTitle} verified as a sponsor.`
          : action === "reject"
            ? `${sponsor.channelTitle} rejected.`
            : action === "ban"
              ? `${sponsor.channelTitle} banned — no new campaigns.`
              : `${sponsor.channelTitle} unbanned.`,
      );
      setPending(null);
      void load();
    } catch (err) {
      toast("error", err instanceof Error ? err.message : "Couldn't update this sponsor.");
      setPending(null);
    } finally {
      setBusy(false);
    }
  }

  function confirmRequest(): ConfirmRequest | null {
    if (!pending) return null;
    const { sponsor, action } = pending;
    switch (action) {
      case "approve":
        return {
          title: `Verify ${sponsor.channelTitle}?`,
          body: "They will be able to request sponsored campaigns (each campaign still needs your review and escrow before it goes live).",
          confirmLabel: "Verify sponsor",
          inputLabel: "Note (optional)",
        };
      case "reject":
        return {
          title: `Reject ${sponsor.channelTitle}?`,
          body: "The applicant will see the reason you enter. They can apply again later.",
          confirmLabel: "Reject",
          danger: true,
          inputLabel: "Rejection reason (shown to the applicant)",
          inputRequired: true,
          inputPlaceholder: "e.g. Couldn't verify channel ownership",
        };
      case "ban":
        return {
          title: `Ban ${sponsor.channelTitle}?`,
          body: "They will be blocked from requesting new campaigns. Any live campaign and its escrow stay protected — handle those separately.",
          confirmLabel: "Ban sponsor",
          danger: true,
          inputLabel: "Reason",
          inputRequired: true,
          inputPlaceholder: "Shown in audit activity",
        };
      case "unban":
        return {
          title: `Unban ${sponsor.channelTitle}?`,
          body: "They will be able to request campaigns again (each still needs review and escrow).",
          confirmLabel: "Unban sponsor",
        };
    }
  }

  const request = confirmRequest();

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div className="page-head">
        <div>
          <div className="queue-title-row">
            <h1 className="page-title">Sponsors</h1>
            {/* Reserved slot: the pending badge loading in/out never shifts the header. */}
            <span className="queue-pending-slot">
              {badgeText(pendingCount) && (
                <span className="pill pill-gold" aria-label={`${pendingCount} pending`}>
                  {badgeText(pendingCount)} pending
                </span>
              )}
            </span>
          </div>
          <p className="page-sub">
            {unavailable
              ? "Channel sponsors who applied to run sponsored raffles."
              : pendingCount > 0
                ? `${pendingCount} application${pendingCount === 1 ? "" : "s"} waiting for review.`
                : "Channel sponsors who applied to run sponsored raffles."}
          </p>
        </div>
        <button
          onClick={() => void load()}
          className="btn"
          aria-label="Refresh sponsors"
          aria-busy={refreshing}
          disabled={refreshing}
        >
          <IconRefresh size={16} aria-hidden="true" className={refreshing ? "icon-spin" : undefined} /> Refresh
        </button>
      </div>

      {sponsors === null ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }} role="status" aria-label="Loading sponsors">
          <div className="skeleton queue-filter-skeleton" />
          {[0, 1, 2].map((i) => <div key={i} className="skeleton" style={{ height: 128 }} />)}
        </div>
      ) : unavailable ? (
        <div className="empty-state queue-empty" role="status">
          <IconSpeakerphone size={30} stroke={1.5} style={{ marginBottom: 8 }} aria-hidden="true" />
          <p style={{ margin: "0 0 6px", fontSize: 14, fontWeight: 700 }}>Sponsor queue isn't available yet</p>
          <p style={{ margin: "0 0 14px", fontSize: 13 }}>
            The backend endpoint (GET /api/admin/sponsors) hasn't landed. Applications will appear here once it does.
          </p>
          <button className="btn" onClick={() => void load()} disabled={refreshing} aria-busy={refreshing}>Retry</button>
        </div>
      ) : !hasLoaded && error ? (
        <div className="empty-state queue-empty" role="alert">
          <IconAlertTriangle size={30} stroke={1.5} style={{ marginBottom: 8, color: "var(--danger-text)" }} aria-hidden="true" />
          <p style={{ margin: "0 0 6px", fontSize: 14, fontWeight: 700 }}>Couldn't load sponsors</p>
          <p style={{ margin: "0 0 14px", fontSize: 13 }}>{error}</p>
          <button className="btn" onClick={() => void load()} disabled={refreshing} aria-busy={refreshing}>Retry</button>
        </div>
      ) : (
        <>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }} role="group" aria-label="Sponsor status filter">
              {FILTERS.map(({ key, label }) => {
                const count = key === "all" ? sponsors.length : sponsors.filter((s) => s.status === key).length;
                return (
                  <button
                    key={key}
                    className="chip"
                    aria-pressed={filter === key}
                    aria-label={`${label}, ${count} sponsor${count === 1 ? "" : "s"}`}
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
                placeholder="Search channel, username, owner…"
                aria-label="Search sponsors"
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
            {visible.length} sponsor{visible.length === 1 ? "" : "s"} shown
          </p>

          {visible.length === 0 ? (
            <div className="empty-state queue-empty" role="status">
              <IconSpeakerphone size={30} stroke={1.5} style={{ marginBottom: 8 }} aria-hidden="true" />
              <p style={{ margin: 0, fontSize: 14 }}>
                {search || filter !== "all"
                  ? "No sponsors match this filter."
                  : "No sponsor applications yet. Channel admins apply from the Mini App's sponsor hub."}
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
              {visible.map((sponsor) => (
                <div key={sponsor.id} className="row-item" style={{ display: "flex", gap: 12 }}>
                  {sponsor.avatarUrl ? (
                    <img
                      src={mediaUrl(sponsor.avatarUrl)}
                      alt=""
                      width={44}
                      height={44}
                      style={{ borderRadius: "50%", objectFit: "cover", flexShrink: 0 }}
                      loading="lazy"
                    />
                  ) : (
                    <span
                      className="user-avatar"
                      style={{ width: 44, height: 44, fontSize: 17, background: "var(--bg-accent)", color: "var(--gold-text)" }}
                      aria-hidden="true"
                    >
                      {sponsor.channelTitle.replace(/^@/, "").slice(0, 1).toUpperCase()}
                    </span>
                  )}
                  <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 5 }}>
                    <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                      <strong style={{ fontSize: 15 }}>{sponsor.channelTitle}</strong>
                      <span className={`pill ${sponsorStatusPill(sponsor.status)}`}>
                        {SPONSOR_STATUS_LABELS[sponsor.status]}
                      </span>
                    </div>
                    <div style={{ fontSize: 12.5, color: "var(--text-secondary)", lineHeight: 1.55, overflowWrap: "anywhere" }}>
                      {[
                        sponsor.channelUsername ? `@${sponsor.channelUsername}` : undefined,
                        sponsor.subscriberCount !== undefined
                          ? `${formatCount(sponsor.subscriberCount)} subscribers`
                          : undefined,
                        sponsor.ownerLabel ? `owner ${sponsor.ownerLabel}` : undefined,
                        sponsor.campaignsCount !== undefined
                          ? `${formatCount(sponsor.campaignsCount)} campaign${sponsor.campaignsCount === 1 ? "" : "s"}`
                          : undefined,
                        sponsor.earningsUsd !== undefined ? `earned ${formatUsd(sponsor.earningsUsd)}` : undefined,
                        sponsor.prizesPaidUsd !== undefined
                          ? `prizes paid ${formatUsd(sponsor.prizesPaidUsd)}`
                          : undefined,
                        sponsor.verifyMethod ? `verified via ${sponsor.verifyMethod}` : undefined,
                        sponsor.createdAt
                          ? `applied ${new Date(sponsor.createdAt).toLocaleDateString()}`
                          : undefined,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                      {sponsor.note && <div>Note: {sponsor.note}</div>}
                    </div>
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                      {(sponsor.status === "pending" || sponsor.status === "rejected") && (
                        <button
                          className="btn btn-teal"
                          disabled={busy}
                          aria-label={`Approve ${sponsor.channelTitle}`}
                          onClick={() => setPending({ sponsor, action: "approve" })}
                        >
                          <IconCheck size={16} aria-hidden="true" /> Approve
                        </button>
                      )}
                      {sponsor.status === "pending" && (
                        <button
                          className="btn btn-danger-ghost"
                          disabled={busy}
                          aria-label={`Reject ${sponsor.channelTitle}`}
                          onClick={() => setPending({ sponsor, action: "reject" })}
                        >
                          <IconX size={16} aria-hidden="true" /> Reject
                        </button>
                      )}
                      {sponsor.status === "banned" ? (
                        <button
                          className="btn btn-teal"
                          disabled={busy}
                          aria-label={`Unban ${sponsor.channelTitle}`}
                          onClick={() => setPending({ sponsor, action: "unban" })}
                        >
                          <IconUserCheck size={16} aria-hidden="true" /> Unban
                        </button>
                      ) : (
                        <button
                          className="btn btn-danger-ghost"
                          disabled={busy}
                          aria-label={`Ban ${sponsor.channelTitle}`}
                          onClick={() => setPending({ sponsor, action: "ban" })}
                        >
                          <IconBan size={16} aria-hidden="true" /> Ban
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              ))}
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
