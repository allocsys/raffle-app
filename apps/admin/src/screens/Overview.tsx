// Overview (27 Dec 2026 redesign): scannable stat cards, pending-review
// banner, 30-day activity chart from GET /api/admin/stats/timeseries (real
// daily buckets — no invented data; chart hides behind an error+retry if the
// endpoint fails), money-flow bars + pending donut from aggregate stats, and
// a listings preview. Stats are fetched once in App (shared with nav badge).
import type { ReviewSection } from "@/screens/ReviewsHub";
import { useEffect, useState } from "react";
import { IconCash, IconInbox, IconList, IconPlus, IconTicket, IconUsers } from "@tabler/icons-react";
import type { Listing } from "@/lib/listings";
import { ListingRow } from "@/components/ListingRow";
import { useAuth } from "@/lib/auth";
import { fetchTimeseries, type PlatformStats } from "@/lib/reviewsApi";
import {
  donutSegments,
  formatCount,
  formatUsd,
  listingSellThrough,
  moneyFlowBars,
  pendingQueueSlices,
  pendingTotal,
  timeseriesBars,
  TIMESERIES_METRICS,
  type TimeseriesDay,
  type TimeseriesMetric,
} from "@/lib/charts";

interface OverviewProps {
  listings: Listing[];
  stats: PlatformStats | null;
  statsError: string | null;
  onRetryStats: () => void;
  onOpenQueue: (section: ReviewSection) => void;
  onOpenListings: () => void;
  onEditListing: (id: string) => void;
  onTogglePause: (id: string) => void;
  onEndListing: (id: string) => void;
  onDeleteListing: (id: string) => void;
  onCloneListing: (id: string) => void;
  onToggleFeatured: (id: string, isFeatured: boolean) => void;
  onNewListing: () => void;
}

export function Overview(props: OverviewProps) {
  const { listings, stats, statsError, onRetryStats, onOpenQueue, onOpenListings, onNewListing } = props;
  const { token } = useAuth();
  const [series, setSeries] = useState<TimeseriesDay[] | null>(null);
  const [seriesError, setSeriesError] = useState<string | null>(null);
  const [metric, setMetric] = useState<TimeseriesMetric>("ticketSalesUsd");
  const [seriesNonce, setSeriesNonce] = useState(0);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    fetchTimeseries(token, 30)
      .then((loaded) => { if (!cancelled) { setSeries(loaded); setSeriesError(null); } })
      .catch((err: Error) => { if (!cancelled) setSeriesError(err.message || "Couldn't load activity chart."); });
    return () => { cancelled = true; };
  }, [token, seriesNonce]);

  const pending = pendingTotal(stats);
  const sellThrough = listingSellThrough(listings);
  const metricMeta = TIMESERIES_METRICS.find((m) => m.key === metric)!;
  const chart = series ? timeseriesBars(series, metric) : null;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 22 }}>
      <div className="page-head">
        <div>
          <h1 className="page-title">Overview</h1>
          <p className="page-sub">Platform health at a glance — money, tickets and what needs review.</p>
        </div>
        <button className="btn btn-gold" onClick={onNewListing}>
          <IconPlus size={17} stroke={2.25} /> New listing
        </button>
      </div>

      {statsError && (
        <div className="alert-error" role="alert" style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
          <span>{statsError}</span>
          <button className="btn" onClick={onRetryStats}>Retry</button>
        </div>
      )}

      {!stats && !statsError ? (
        <div className="stat-grid" role="status" aria-label="Loading stats">
          {[0, 1, 2, 3].map((i) => <div key={i} className="skeleton" style={{ height: 118 }} />)}
        </div>
      ) : stats ? (
        <div className="stat-grid">
          <StatCard icon={<IconUsers size={19} stroke={2} />} tint="var(--bg-accent)" color="var(--gold-text)"
            label="Total users" value={formatCount(stats.totalUsers)}
            sub={`${formatCount(stats.totalReferrals)} referrals`} />
          <StatCard icon={<IconTicket size={19} stroke={2} />} tint="rgba(124,92,255,0.16)" color="var(--violet)"
            label="Tickets sold" value={formatCount(stats.ticketsSold)}
            sub={`${sellThrough.pct}% sell-through`} />
          <StatCard icon={<IconList size={19} stroke={2} />} tint="var(--bg-success)" color="var(--teal-text)"
            label="Open listings" value={`${stats.openItems} / ${stats.totalItems}`}
            sub="open / total" />
          <StatCard icon={<IconCash size={19} stroke={2} />} tint="var(--bg-accent)" color="var(--gold-text)"
            label="Ticket sales" value={formatUsd(stats.totalTicketSalesUsd)}
            sub={`liability ${formatUsd(stats.walletLiabilityUsd)}`} />
        </div>
      ) : null}

      {stats && (pending > 0 || stats.pendingSponsors > 0 || stats.pendingCampaigns > 0 || stats.pendingEscrow > 0) && (
        <section className="card hero-card" style={{ padding: "16px 18px", display: "flex", flexDirection: "column", gap: 10 }} aria-label="Needs attention">
          <strong style={{ fontSize: 15, display: "flex", alignItems: "center", gap: 8 }}>
            <IconInbox size={18} stroke={2} aria-hidden="true" /> Needs your attention
          </strong>
          {stats.pendingEscrow > 0 && (
            <button className="btn btn-gold" style={{ minHeight: 48, justifyContent: "space-between" }} onClick={() => onOpenQueue("campaigns")}>
              <span>Confirm escrow receipt{stats.pendingEscrow === 1 ? "" : "s"} — campaign goes live after this</span>
              <span className="nav-badge">{stats.pendingEscrow}</span>
            </button>
          )}
          {stats.pendingCampaigns > 0 && (
            <button className="btn" style={{ minHeight: 48, justifyContent: "space-between" }} onClick={() => onOpenQueue("campaigns")}>
              <span>Review campaign request{stats.pendingCampaigns === 1 ? "" : "s"}</span>
              <span className="nav-badge">{stats.pendingCampaigns}</span>
            </button>
          )}
          {stats.pendingSponsors > 0 && (
            <button className="btn" style={{ minHeight: 48, justifyContent: "space-between" }} onClick={() => onOpenQueue("sponsors")}>
              <span>Review sponsor application{stats.pendingSponsors === 1 ? "" : "s"}</span>
              <span className="nav-badge">{stats.pendingSponsors}</span>
            </button>
          )}
          {pending > 0 && (
            <button className="btn" style={{ minHeight: 48, justifyContent: "space-between" }} onClick={() => onOpenQueue(stats.pendingTopups > 0 ? "topups" : stats.pendingWithdrawals > 0 ? "withdrawals" : "kyc")}>
              <span>{stats.pendingTopups} top-ups · {stats.pendingWithdrawals} withdrawals ({formatUsd(stats.pendingWithdrawalsUsd)}) · {stats.pendingKyc} KYC</span>
              <span className="nav-badge">{pending}</span>
            </button>
          )}
        </section>
      )}

      <section className="card" style={{ padding: 18 }} aria-label="Activity last 30 days">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap", marginBottom: 14 }}>
          <div>
            <h2 className="section-title">Activity · last 30 days</h2>
            {chart && (
              <p style={{ margin: "5px 0 0", fontSize: 13, color: "var(--text-secondary)" }}>
                <strong style={{ color: "var(--text-primary)", fontSize: 16 }}>
                  {metricMeta.money ? formatUsd(chart.total) : formatCount(chart.total)}
                </strong>{" "}
                {metricMeta.label.toLowerCase()} in 30 days
              </p>
            )}
          </div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }} role="group" aria-label="Chart metric">
            {TIMESERIES_METRICS.map((m) => (
              <button key={m.key} className="chip" aria-pressed={metric === m.key} onClick={() => setMetric(m.key)}>
                {m.label}
              </button>
            ))}
          </div>
        </div>

        {seriesError ? (
          <div className="alert-error" role="alert" style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
            <span>{seriesError}</span>
            <button className="btn" onClick={() => setSeriesNonce((n) => n + 1)}>Retry</button>
          </div>
        ) : !series || !chart ? (
          <div className="skeleton" style={{ height: 150 }} role="status" aria-label="Loading activity chart" />
        ) : chart.total === 0 ? (
          <p style={{ fontSize: 13.5, color: "var(--text-secondary)", margin: 0, padding: "28px 0", textAlign: "center" }}>
            No {metricMeta.label.toLowerCase()} in the last 30 days yet.
          </p>
        ) : (
          <>
            <svg
              viewBox="0 0 600 150" width="100%" height="150" preserveAspectRatio="none"
              role="img"
              aria-label={`${metricMeta.label} per day, last 30 days. Total ${metricMeta.money ? formatUsd(chart.total) : formatCount(chart.total)}, busiest day ${metricMeta.money ? formatUsd(chart.max) : formatCount(chart.max)}.`}
            >
              {chart.fractions.map((fraction, i) => {
                const slot = 600 / Math.max(1, chart.fractions.length);
                const h = Math.max(fraction > 0 ? 4 : 0, fraction * 128);
                return (
                  <rect
                    key={series[i].date || i}
                    x={i * slot + 2} y={140 - h} width={Math.max(3, slot - 4)} height={h} rx={3}
                    fill={i === chart.fractions.length - 1 ? "var(--gold-bright)" : "var(--violet-bright)"}
                    opacity={fraction === 0 ? 0.25 : 0.55 + fraction * 0.45}
                  >
                    <title>{series[i].date}: {metricMeta.money ? formatUsd(series[i][metric]) : formatCount(series[i][metric])}</title>
                  </rect>
                );
              })}
              <line x1="0" y1="140" x2="600" y2="140" stroke="var(--border)" strokeWidth="1" />
            </svg>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5, color: "var(--text-muted)", marginTop: 6 }}>
              <span>{series[0]?.date}</span>
              <span>today</span>
            </div>
          </>
        )}
      </section>

      {stats && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: 12 }}>
          <section className="card" style={{ padding: 18 }} aria-label="Money flow">
            <h2 className="section-title" style={{ marginBottom: 14 }}>Money flow · all-time</h2>
            <svg viewBox="0 0 340 170" width="100%" role="img"
              aria-label={moneyFlowBars(stats).map((b) => `${b.label} ${b.display}`).join(", ")}>
              {moneyFlowBars(stats).map((bar, i) => {
                const y = 8 + i * 32;
                const colors = ["var(--teal)", "var(--gold-bright)", "var(--violet)", "var(--danger)", "var(--gold)"];
                return (
                  <g key={bar.label}>
                    <text x="0" y={y + 11} fontSize="10.5" fill="var(--text-secondary)">{bar.label}</text>
                    <rect x="108" y={y} width="138" height="14" rx="7" fill="var(--surface-1)" />
                    <rect x="108" y={y} width={Math.max(3, bar.fraction * 138)} height="14" rx="7" fill={colors[i]} />
                    <text x="254" y={y + 11} fontSize="10.5" fontWeight="700" fill="var(--text-primary)">{bar.display}</text>
                  </g>
                );
              })}
            </svg>
            {moneyFlowBars(stats).every((b) => b.value === 0) && (
              <p style={{ fontSize: 12.5, color: "var(--text-secondary)", margin: "6px 0 0" }}>
                No money movement yet — bars fill in as top-ups and sales land.
              </p>
            )}
            <p style={{ fontSize: 12.5, color: "var(--text-muted)", margin: "6px 0 0" }}>
              Sell-through: {formatCount(sellThrough.sold)} / {formatCount(sellThrough.total)} tickets ({sellThrough.pct}%)
            </p>
          </section>

          <section className="card" style={{ padding: 18 }} aria-label="Pending review queues">
            <h2 className="section-title" style={{ marginBottom: 14 }}>Pending review</h2>
            {(() => {
              const slices = pendingQueueSlices(stats);
              const circumference = 2 * Math.PI * 42;
              const segments = donutSegments(slices, circumference);
              const colors = ["var(--gold-bright)", "var(--violet)", "var(--teal)"];
              return (
                <div style={{ display: "flex", alignItems: "center", gap: 20, flexWrap: "wrap" }}>
                  <svg viewBox="0 0 110 110" width="112" height="112" role="img"
                    aria-label={slices.map((x) => `${x.label} ${x.value}`).join(", ")}>
                    <circle cx="55" cy="55" r="42" fill="none" stroke="var(--surface-1)" strokeWidth="16" />
                    {slices.map((slice, i) => (
                      <circle key={slice.label} cx="55" cy="55" r="42" fill="none"
                        stroke={colors[i]} strokeWidth="16"
                        strokeDasharray={`${segments[i].dash} ${circumference}`}
                        strokeDashoffset={segments[i].offset}
                        transform="rotate(-90 55 55)" />
                    ))}
                    <text x="55" y="54" textAnchor="middle" fontSize="21" fontWeight="800" fill="var(--text-primary)">{pending}</text>
                    <text x="55" y="70" textAnchor="middle" fontSize="9" fill="var(--text-muted)">{pending === 0 ? "all clear" : "pending"}</text>
                  </svg>
                  <div>
                  {pending === 0 && (
                    <p style={{ margin: "0 0 9px", fontSize: 13.5, color: "var(--teal-text)", fontWeight: 700 }}>
                      Nothing pending — queues are clear.
                    </p>
                  )}
                  <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 9, fontSize: 13.5 }}>
                    {slices.map((slice, i) => (
                      <li key={slice.label} style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <span style={{ width: 10, height: 10, borderRadius: 3, background: colors[i], flexShrink: 0 }} />
                        {slice.label}: <strong>{slice.value}</strong>
                        {slice.label === "Withdrawals" && (
                          <span style={{ color: "var(--text-muted)" }}>({formatUsd(stats.pendingWithdrawalsUsd)})</span>
                        )}
                      </li>
                    ))}
                  </ul>
                  </div>
                </div>
              );
            })()}
          </section>
        </div>
      )}

      <section>
        <div className="page-head" style={{ marginBottom: 10 }}>
          <h2 className="section-title">Listings</h2>
          {listings.length > 6 && (
            <button className="btn btn-ghost" onClick={onOpenListings}>View all {listings.length}</button>
          )}
        </div>
        {listings.length === 0 ? (
          <div className="empty-state">
            <p style={{ margin: "0 0 14px", fontSize: 14 }}>No listings yet. Create the first one to start selling tickets.</p>
            <button className="btn btn-gold" onClick={onNewListing}><IconPlus size={16} stroke={2.25} /> New listing</button>
          </div>
        ) : (
          <div className="row-list">
            {listings.slice(0, 6).map((listing) => (
              <ListingRow
                key={listing.id}
                listing={listing}
                onEdit={props.onEditListing}
                onTogglePause={props.onTogglePause}
                onEndListing={props.onEndListing}
                onDelete={props.onDeleteListing}
                onClone={props.onCloneListing}
                onToggleFeatured={props.onToggleFeatured}
              />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

function StatCard({ icon, tint, color, label, value, sub }: {
  icon: React.ReactNode; tint: string; color: string; label: string; value: string; sub: string;
}) {
  return (
    <div className="card stat-card">
      <span className="stat-icon" style={{ background: tint, color }}>{icon}</span>
      <span className="stat-value">{value}</span>
      <span>
        <span className="stat-label">{label}</span>
        <br />
        <span className="stat-sub">{sub}</span>
      </span>
    </div>
  );
}
