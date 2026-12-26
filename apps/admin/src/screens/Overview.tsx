// Screen 16 — Admin listing dashboard (Overview page of the Overview/Listings/Settings top nav).
// See design.md pattern notes: 2x2 platform-stat metric-card grid (users, tickets sold, active
// listings, revenue) with leading icons, listings section as a row-list (reusing ListingRow),
// compact "New listing" button routing to screen 15's create/edit form.
import { useEffect, useState } from "react";
import { IconUsers, IconTicket, IconList, IconCash } from "@tabler/icons-react";
import type { Listing } from "@/lib/listings";
import { ListingRow } from "@/components/ListingRow";
import { useAuth } from "@/lib/auth";
import { fetchStats, type PlatformStats } from "@/lib/reviewsApi";
import { donutSegments, listingSellThrough, moneyFlowBars, pendingQueueSlices } from "@/lib/charts";

interface OverviewProps {
  listings: Listing[];
  onEditListing: (id: string) => void;
  onTogglePause: (id: string) => void;
  onDeleteListing: (id: string) => void;
  onNewListing: () => void;
}

export function Overview({ listings, onEditListing, onTogglePause, onDeleteListing, onNewListing }: OverviewProps) {
  // Real stats from GET /api/admin/stats -- never hardcoded mock numbers
  // (audit). On failure the cards show an error, not invented figures.
  const { token } = useAuth();
  const [stats, setStats] = useState<PlatformStats | null>(null);
  const [statsError, setStatsError] = useState<string | null>(null);
  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    fetchStats(token)
      .then((loaded) => {
        if (!cancelled) setStats(loaded);
      })
      .catch((err: Error) => {
        if (!cancelled) setStatsError(err.message || "Couldn't load platform stats.");
      });
    return () => {
      cancelled = true;
    };
  }, [token]);
  const dash = "—";
  const sellThrough = listingSellThrough(listings);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "1fr 1fr",
          gap: 12,
        }}
      >
        <MetricCard icon={<IconUsers size={18} stroke={1.75} color="var(--text-muted)" />} label="Total users" value={stats ? stats.totalUsers.toLocaleString() : dash} />
        <MetricCard
          icon={<IconTicket size={18} stroke={1.75} color="var(--text-muted)" />}
          label="Tickets sold (all-time)"
          value={stats ? stats.ticketsSold.toLocaleString() : dash}
        />
        <MetricCard icon={<IconList size={18} stroke={1.75} color="var(--text-muted)" />} label="Open / total listings" value={stats ? `${stats.openItems} / ${stats.totalItems}` : dash} />
        <MetricCard
          icon={<IconCash size={18} stroke={1.75} color="var(--text-muted)" />}
          label="Ticket sales (all-time)"
          value={stats ? `$${stats.totalTicketSalesUsd.toLocaleString()}` : dash}
        />
      </div>
      {statsError && <p style={{ fontSize: 13, color: "var(--danger)", margin: 0 }}>{statsError}</p>}
      {stats && (
        <p style={{ fontSize: 13, color: "var(--text-secondary)", margin: 0, lineHeight: 1.6 }}>
          Pending review: {stats.pendingTopups} top-ups · {stats.pendingWithdrawals} withdrawals
          (${stats.pendingWithdrawalsUsd.toLocaleString()}) · {stats.pendingKyc} KYC
          <br />
          Top-ups ${stats.totalTopupsUsd.toLocaleString()} · Payouts $
          {stats.totalPayoutsUsd.toLocaleString()} · Refunds ${stats.totalRefundsUsd.toLocaleString()}{" "}
          · Wallet liability ${stats.walletLiabilityUsd.toLocaleString()} · Referrals{" "}
          {stats.totalReferrals.toLocaleString()}
        </p>
      )}

      {!stats && !statsError && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 12 }} role="status" aria-label="Loading stats">
          <div className="skeleton" style={{ height: 190 }} />
          <div className="skeleton" style={{ height: 190 }} />
        </div>
      )}
      {stats && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 12 }}>
          <section aria-label="Money flow" style={chartCardStyle}>
            <h2 style={chartTitleStyle}>Money flow (all-time)</h2>
            <svg viewBox="0 0 320 170" width="100%" role="img" aria-label={moneyFlowBars(stats).map((b) => `${b.label} ${b.display}`).join(", ")}>
              {moneyFlowBars(stats).map((bar, i) => {
                const y = 8 + i * 32;
                const colors = ["var(--teal)", "var(--accent)", "var(--violet)", "var(--danger)", "var(--gold)"];
                return (
                  <g key={bar.label}>
                    <text x="0" y={y + 11} fontSize="10" fill="var(--text-secondary)">{bar.label}</text>
                    <rect x="104" y={y} width="140" height="14" rx="7" fill="var(--surface-1)" />
                    <rect x="104" y={y} width={Math.max(bar.fraction > 0 ? 6 : 0, bar.fraction * 140)} height="14" rx="7" fill={colors[i]} />
                    <text x="252" y={y + 11} fontSize="10" fontWeight="600" fill="var(--text-primary)">{bar.display}</text>
                  </g>
                );
              })}
            </svg>
            <p style={{ fontSize: 12, color: "var(--text-muted)", margin: "4px 0 0" }}>
              Sell-through across listings: {sellThrough.sold.toLocaleString()} / {sellThrough.total.toLocaleString()} tickets ({sellThrough.pct}%)
            </p>
          </section>
          <section aria-label="Pending review queues" style={chartCardStyle}>
            <h2 style={chartTitleStyle}>Pending review</h2>
            {(() => {
              const slices = pendingQueueSlices(stats);
              const total = slices.reduce((sum, x) => sum + x.value, 0);
              const circumference = 2 * Math.PI * 42;
              const segments = donutSegments(slices, circumference);
              const colors = ["var(--accent)", "var(--violet)", "var(--teal)"];
              return (
                <div style={{ display: "flex", alignItems: "center", gap: 18 }}>
                  <svg viewBox="0 0 110 110" width="110" height="110" role="img" aria-label={slices.map((x) => `${x.label} ${x.value}`).join(", ")}>
                    <circle cx="55" cy="55" r="42" fill="none" stroke="var(--surface-1)" strokeWidth="16" />
                    {slices.map((slice, i) => (
                      <circle
                        key={slice.label}
                        cx="55" cy="55" r="42" fill="none"
                        stroke={colors[i]} strokeWidth="16"
                        strokeDasharray={`${segments[i].dash} ${circumference}`}
                        strokeDashoffset={segments[i].offset}
                        transform="rotate(-90 55 55)"
                      />
                    ))}
                    <text x="55" y="52" textAnchor="middle" fontSize="20" fontWeight="700" fill="var(--text-primary)">{total}</text>
                    <text x="55" y="68" textAnchor="middle" fontSize="9" fill="var(--text-muted)">pending</text>
                  </svg>
                  <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 8, fontSize: 13 }}>
                    {slices.map((slice, i) => (
                      <li key={slice.label} style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <span style={{ width: 10, height: 10, borderRadius: 3, background: colors[i], flexShrink: 0 }} />
                        {slice.label}: <strong>{slice.value}</strong>
                        {slice.label === "Withdrawals" && <span style={{ color: "var(--text-muted)" }}>(${stats.pendingWithdrawalsUsd.toLocaleString()})</span>}
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })()}
          </section>
        </div>
      )}

      <section>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
          <p style={{ fontSize: 13, color: "var(--text-secondary)", margin: 0 }}>Listings</p>
          <button
            onClick={onNewListing}
            style={{
              background: "var(--accent)",
              color: "var(--on-accent)",
              border: "none",
              borderRadius: "var(--radius-sm)",
              padding: "6px 12px",
              fontSize: 13,
              fontWeight: 500,
            }}
          >
            New listing
          </button>
        </div>
        {listings.length === 0 ? (
          <p style={{ textAlign: "center", fontSize: 13, color: "var(--text-muted)", padding: "32px 0", margin: 0, border: "1px dashed var(--border)", borderRadius: "var(--radius-card)" }}>
            No listings yet. Create the first one to start selling tickets.
          </p>
        ) : (
        <div style={{ border: "1px solid var(--border)", borderRadius: "var(--radius-sm)", overflow: "hidden" }}>
          {listings.map((listing, i) => (
            <div key={listing.id} style={{ borderTop: i === 0 ? "none" : "1px solid var(--border)" }}>
              <ListingRow listing={listing} onEdit={onEditListing} onTogglePause={onTogglePause} onDelete={onDeleteListing} />
            </div>
          ))}
        </div>
        )}
      </section>
    </div>
  );
}

function MetricCard({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) {
  return (
    <div
      style={{
        background: "var(--surface-2)",
        border: "1px solid var(--border)",
        borderRadius: "var(--radius-card)",
        padding: 14,
        display: "flex",
        flexDirection: "column",
        gap: 6,
      }}
    >
      <span style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, color: "var(--text-muted)" }}>
        {icon}
        {label}
      </span>
      <span style={{ fontSize: 24, fontWeight: 500 }}>{value}</span>
    </div>
  );
}

const chartCardStyle: React.CSSProperties = {
  background: "var(--surface-2)",
  border: "1px solid var(--border)",
  borderRadius: "var(--radius-card)",
  padding: 16,
};
const chartTitleStyle: React.CSSProperties = {
  fontSize: 13,
  fontWeight: 600,
  color: "var(--text-secondary)",
  margin: "0 0 12px",
  textTransform: "uppercase",
  letterSpacing: "0.05em",
};
