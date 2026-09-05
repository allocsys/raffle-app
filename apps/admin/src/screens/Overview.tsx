// Screen 16 — Admin listing dashboard (Overview page of the Overview/Listings/Settings top nav).
// See design.md pattern notes: 2x2 platform-stat metric-card grid (users, tickets sold, active
// listings, revenue) with leading icons, listings section as a row-list (reusing ListingRow),
// compact "New listing" button routing to screen 15's create/edit form.
import { IconUsers, IconTicket, IconList, IconCash } from "@tabler/icons-react";
import { MOCK_PLATFORM_STATS, type Listing } from "@/lib/mockData";
import { ListingRow } from "@/components/ListingRow";

interface OverviewProps {
  listings: Listing[];
  onEditListing: (id: string) => void;
  onTogglePause: (id: string) => void;
  onDeleteListing: (id: string) => void;
  onNewListing: () => void;
}

export function Overview({ listings, onEditListing, onTogglePause, onDeleteListing, onNewListing }: OverviewProps) {
  const stats = MOCK_PLATFORM_STATS;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "1fr 1fr",
          gap: 12,
        }}
      >
        <MetricCard icon={<IconUsers size={18} stroke={1.75} color="var(--text-muted)" />} label="Total users" value={stats.totalUsers.toLocaleString()} />
        <MetricCard
          icon={<IconTicket size={18} stroke={1.75} color="var(--text-muted)" />}
          label="Tickets sold (all-time)"
          value={stats.totalTicketsSold.toLocaleString()}
        />
        <MetricCard icon={<IconList size={18} stroke={1.75} color="var(--text-muted)" />} label="Active listings" value={String(stats.activeListings)} />
        <MetricCard
          icon={<IconCash size={18} stroke={1.75} color="var(--text-muted)" />}
          label="Revenue (30d)"
          value={`$${stats.revenue30dUsd.toLocaleString()}`}
        />
      </div>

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
