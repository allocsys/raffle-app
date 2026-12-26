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

      <section>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
          <p style={{ fontSize: 13, color: "var(--text-secondary)", margin: 0 }}>Listings</p>
          <button
            onClick={onNewListing}
            style={{
              background: "var(--accent)",
              color: "#fff",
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
        <div style={{ border: "1px solid var(--border)", borderRadius: "var(--radius-sm)", overflow: "hidden" }}>
          {listings.map((listing, i) => (
            <div key={listing.id} style={{ borderTop: i === 0 ? "none" : "1px solid var(--border)" }}>
              <ListingRow listing={listing} onEdit={onEditListing} onTogglePause={onTogglePause} onDelete={onDeleteListing} />
            </div>
          ))}
        </div>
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
