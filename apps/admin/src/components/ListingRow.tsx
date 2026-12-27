// Listing row (27 Dec 2026 redesign): thumbnail, title + status/featured/
// category pills, gold sell-through bar, economics caption, 44px icon actions
// (feature, clone, edit, pause/resume, delete).
import { mediaUrl } from "@/lib/apiBase";
import { IconCopy, IconEdit, IconFlag, IconPhoto, IconPlayerPause, IconPlayerPlay, IconStar, IconStarFilled, IconTrash } from "@tabler/icons-react";
import { memo } from "react";
import type { Listing } from "@/lib/listings";

interface ListingRowProps {
  listing: Listing;
  onEdit: (id: string) => void;
  onTogglePause: (id: string) => void;
  onDelete: (id: string) => void;
  onClone?: (id: string) => void;
  onToggleFeatured?: (id: string, isFeatured: boolean) => void;
  onEndListing?: (id: string) => void;
}

export const ListingRow = memo(function ListingRow({ listing, onEdit, onTogglePause, onDelete, onClone, onToggleFeatured, onEndListing }: ListingRowProps) {
  const progressPct =
    listing.ticketCount > 0
      ? Math.min(100, Math.round((listing.ticketsSold / listing.ticketCount) * 100))
      : 0;
  const isEnded = listing.status === "ended";
  const isPaused = listing.status === "paused";
  // The backend decides and enforces this.
  const canDelete = listing.deletable ?? listing.ticketsSold === 0;

  return (
    <div className="row-item" style={{ display: "flex", gap: 14 }}>
      <div
        style={{
          width: 68, height: 68, borderRadius: 14, overflow: "hidden", flexShrink: 0,
          background: "var(--gradient-hero)", border: "1px solid var(--border)",
          display: "flex", alignItems: "center", justifyContent: "center", color: "var(--text-muted)",
        }}
      >
        {listing.displayImageUrl || listing.imageUrl ? (
          <img src={mediaUrl(listing.displayImageUrl || listing.imageUrl || "")} alt="" loading="lazy" decoding="async" sizes="72px" style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />
        ) : (
          <IconPhoto size={26} stroke={1.5} />
        )}
      </div>

      <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 7, minWidth: 0 }}>
        <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
          <span style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap", flex: "1 1 160px", minWidth: 0 }}>
            <span style={{ fontSize: 15, fontWeight: 700 }}>{listing.title}</span>
            <StatusPill status={listing.status} />
            {listing.isFeatured && <span className="pill pill-gold">Featured</span>}
            {listing.category && <span className="pill pill-violet">{listing.category}</span>}
          </span>
          <span style={{ display: "flex", flexWrap: "wrap", gap: 2, marginLeft: "auto" }}>
            {onToggleFeatured && (
              <button
                className="icon-btn"
                aria-label={listing.isFeatured ? "Unfeature listing" : "Feature listing"}
                aria-pressed={Boolean(listing.isFeatured)}
                title={listing.isFeatured ? "Unfeature" : "Feature in feed"}
                onClick={() => onToggleFeatured(listing.id, !listing.isFeatured)}
                style={{ color: listing.isFeatured ? "var(--gold-text)" : undefined }}
              >
                {listing.isFeatured ? <IconStarFilled size={18} /> : <IconStar size={18} stroke={1.75} />}
              </button>
            )}
            {onClone && (
              <button className="icon-btn" aria-label="Clone listing" title="Clone" onClick={() => onClone(listing.id)}>
                <IconCopy size={17} stroke={1.75} />
              </button>
            )}
            <button className="icon-btn" aria-label="Edit listing" title="Edit" onClick={() => onEdit(listing.id)}>
              <IconEdit size={17} stroke={1.75} />
            </button>
            {!isEnded && (
              <button
                className="icon-btn"
                aria-label={isPaused ? "Resume listing" : "Pause listing"}
                title={isPaused ? "Resume" : "Pause"}
                onClick={() => onTogglePause(listing.id)}
              >
                {isPaused ? <IconPlayerPlay size={17} stroke={1.75} /> : <IconPlayerPause size={17} stroke={1.75} />}
              </button>
            )}
            {!isEnded && onEndListing && (
              <button
                className="icon-btn"
                aria-label="End listing now"
                title="End now (draw or refund)"
                onClick={() => onEndListing(listing.id)}
                style={{ color: "var(--danger-text)" }}
              >
                <IconFlag size={17} stroke={1.75} />
              </button>
            )}
            <button
              className="icon-btn"
              aria-label={canDelete ? "Delete listing" : "This listing can't be deleted"}
              title={canDelete ? "Delete" : "Sold or sponsored listings can't be deleted"}
              disabled={!canDelete}
              onClick={() => canDelete && onDelete(listing.id)}
              style={{ color: canDelete ? "var(--danger-text)" : undefined }}
            >
              <IconTrash size={17} stroke={1.75} />
            </button>
          </span>
        </div>

        <div
          className="progress-track"
          role="progressbar"
          aria-valuenow={progressPct}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label={`${progressPct}% sold`}
        >
          <div
            className="progress-fill"
            style={{
              width: `${progressPct}%`,
              background: listing.status === "active" ? undefined : "var(--text-muted)",
            }}
          />
        </div>

        <span style={{ fontSize: 12.5, color: "var(--text-secondary)" }}>
          <strong style={{ color: "var(--text-primary)" }}>
            {listing.ticketsSold.toLocaleString()}/{listing.ticketCount.toLocaleString()}
          </strong>{" "}
          tickets ({progressPct}%) · ${listing.ticketPriceUsd.toLocaleString()} each ·{" "}
          {listing.marginPct}% margin · ends {new Date(listing.endsAt).toLocaleDateString()}
          {listing.viewCount ? ` · ${listing.viewCount.toLocaleString()} views` : ""}
        </span>
      </div>
    </div>
  );
});

function StatusPill({ status }: { status: Listing["status"] }) {
  if (status === "active") return <span className="pill pill-teal">Active</span>;
  if (status === "paused") return <span className="pill pill-gold">Paused</span>;
  return <span className="pill pill-muted">Ended</span>;
}
