// Shared row pattern per design.md screen 16/17 notes: "Reuses screen 16's row-list pattern
// exactly ... so the Overview and full-management views read as the same system, not two designs."
// Title + inline icon-button controls (edit, pause/resume, delete) on top row, progress bar below,
// tickets-sold/total + margin as a muted caption line underneath. Paused listings swap the
// progress fill to text-muted instead of accent (color signals status, not just literal progress —
// a stalled bar shouldn't read as "still selling").
import { IconEdit, IconPhoto, IconPlayerPause, IconPlayerPlay, IconTrash } from "@tabler/icons-react";
import type { Listing } from "@/lib/listings";

interface ListingRowProps {
  listing: Listing;
  onEdit: (id: string) => void;
  onTogglePause: (id: string) => void;
  onDelete: (id: string) => void;
}

export function ListingRow({ listing, onEdit, onTogglePause, onDelete }: ListingRowProps) {
  const progressPct = Math.min(100, Math.round((listing.ticketsSold / listing.ticketCount) * 100));
  const isEnded = listing.status === "ended";
  const isPaused = listing.status === "paused";
  const fillColor = listing.status === "active" ? "var(--accent)" : "var(--text-muted)";
  // Mirrors apps/backend/src/api/routes/adminItems.ts's DELETE route: hard delete is only safe
  // once nothing's sold, to avoid orphaning wallet_transactions/tickets/draws rows. Disabling here
  // up front (rather than only after a failed request) tells the admin why immediately.
  const canDelete = listing.ticketsSold === 0;

  return (
    <div style={{ padding: "12px 14px", display: "flex", gap: 14 }}>
      <div style={{ width: 64, height: 64, borderRadius: 10, overflow: "hidden", flexShrink: 0, background: "var(--surface-1)", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--text-muted)" }}>
        {listing.imageUrl ? (
          <img src={listing.imageUrl} alt="" loading="lazy" style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />
        ) : (
          <IconPhoto size={24} stroke={1.5} />
        )}
      </div>
      <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 8, minWidth: 0 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <span style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 14, fontWeight: 600, minWidth: 0 }}>
          {listing.title}
          <StatusBadge status={listing.status} />
        </span>
        <span style={{ display: "flex", gap: 4 }}>
          <IconButton label="Edit listing" onClick={() => onEdit(listing.id)}>
            <IconEdit size={16} stroke={1.75} color="var(--text-muted)" />
          </IconButton>
          {!isEnded && (
            <IconButton
              label={isPaused ? "Resume listing" : "Pause listing"}
              onClick={() => onTogglePause(listing.id)}
            >
              {isPaused ? (
                <IconPlayerPlay size={16} stroke={1.75} color="var(--text-muted)" />
              ) : (
                <IconPlayerPause size={16} stroke={1.75} color="var(--text-muted)" />
              )}
            </IconButton>
          )}
          <IconButton
            label={canDelete ? "Delete listing" : "Can't delete a listing with tickets sold"}
            onClick={() => canDelete && onDelete(listing.id)}
            disabled={!canDelete}
          >
            <IconTrash size={16} stroke={1.75} color={canDelete ? "var(--danger)" : "var(--text-muted)"} />
          </IconButton>
        </span>
      </div>

      <div style={{ height: 6, borderRadius: 3, background: "var(--surface-1)", overflow: "hidden" }}>
        <div style={{ width: `${progressPct}%`, height: "100%", background: fillColor }} />
      </div>

      <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
        {listing.ticketsSold.toLocaleString()}/{listing.ticketCount.toLocaleString()} tickets sold ({progressPct}%) ·{" "}
        {listing.marginPct}% margin · ends {new Date(listing.endsAt).toLocaleDateString()}
      </span>
      </div>
    </div>
  );
}

function StatusBadge({ status }: { status: Listing["status"] }) {
  const label = status === "active" ? "Active" : status === "paused" ? "Paused" : "Ended";
  const color = status === "active" ? "var(--success)" : "var(--text-muted)";
  return (
    <span style={{ fontSize: 11, color, fontWeight: 700, border: "1px solid var(--border)", borderRadius: 999, padding: "2px 8px", flexShrink: 0 }}>
      {label}
    </span>
  );
}

function IconButton({
  label,
  onClick,
  disabled,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
      style={{
        background: "none",
        border: "none",
        padding: 6,
        minWidth: 40,
        minHeight: 40,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: "var(--radius-sm)",
        display: "flex",
        opacity: disabled ? 0.5 : 1,
        cursor: disabled ? "not-allowed" : "pointer",
      }}
    >
      {children}
    </button>
  );
}
