// Shared card pattern per design.md "Approved Patterns" (screen 1) — reused as-is on the
// Watchlist screen (8), which is the feed filtered to saved items, not a distinct visual language.
// Scaffold: no live countdown/progress logic yet. Image loading and the watchlist icon are real
// (see ItemImage in this file) — items without an imageUrl fall back to an IconPhoto placeholder
// tile rather than literal "photo" text, matching the pattern used on screen 2 (ItemDetail).

import { useState } from "react";
import { IconHeart, IconHeartFilled, IconPhoto } from "@tabler/icons-react";
import { useLanguage, Ltr } from "@/lib/i18n";

export interface Item {
  id: string;
  title: string;
  imageUrl?: string;
  priceUsd: number;
  priceToman: number;
  oddsLabel: string;
  timeLeftLabel: string;
  ticketsSold: number;
  ticketsTotal: number;
  watchlisted: boolean;
}

interface ItemCardProps {
  item: Item;
  onSelect?: (id: string) => void;
  onToggleWatchlist?: (id: string) => void;
}

// Real <img> with a loading skeleton and a graceful fallback to the IconPhoto tile if there's no
// imageUrl or the load fails (broken URL, offline, etc.) — never leaves a dead/broken-image icon
// visible to the user. Exported so screen 2 (ItemDetail) can reuse the exact same image/fallback
// behavior instead of duplicating it with a different aspect ratio wrapper.
export function ItemImage({
  imageUrl,
  title,
  aspectRatio = "16 / 10",
  iconSize = 28,
}: {
  imageUrl?: string;
  title: string;
  aspectRatio?: string;
  iconSize?: number;
}) {
  const [status, setStatus] = useState<"loading" | "loaded" | "error">(imageUrl ? "loading" : "error");

  return (
    <div
      style={{
        position: "relative",
        aspectRatio,
        background: "var(--surface-1)",
        overflow: "hidden",
      }}
    >
      {imageUrl && status !== "error" && (
        <img
          src={imageUrl}
          alt={title}
          onLoad={() => setStatus("loaded")}
          onError={() => setStatus("error")}
          style={{
            width: "100%",
            height: "100%",
            objectFit: "cover",
            display: "block",
            opacity: status === "loaded" ? 1 : 0,
            transition: "opacity 0.15s ease",
          }}
        />
      )}
      {status !== "loaded" && (
        <div
          style={{
            position: "absolute",
            inset: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            color: "var(--text-muted)",
          }}
        >
          <IconPhoto size={iconSize} stroke={1.5} />
        </div>
      )}
    </div>
  );
}

export function ItemCard({ item, onSelect, onToggleWatchlist }: ItemCardProps) {
  const { strings } = useLanguage();
  const progressPct = Math.min(100, Math.round((item.ticketsSold / item.ticketsTotal) * 100));

  return (
    <div
      onClick={() => onSelect?.(item.id)}
      style={{
        background: "var(--surface-2)",
        border: "1px solid var(--border)",
        borderRadius: "var(--radius-card)",
        overflow: "hidden",
        cursor: "pointer",
      }}
    >
      <ItemImage imageUrl={item.imageUrl} title={item.title} />

      <div style={{ padding: 12, display: "flex", flexDirection: "column", gap: 6 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
          <span style={{ fontSize: 14, fontWeight: 500 }}>{item.title}</span>
          <span style={{ fontSize: 12, color: "var(--text-muted)" }}>{item.timeLeftLabel}</span>
        </div>

        <div style={{ fontSize: 13, color: "var(--text-secondary)" }}>
          <Ltr>${item.priceUsd.toFixed(2)}</Ltr>{strings.itemCard.perTicket} · {item.oddsLabel}
          <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
            ≈ <Ltr>{item.priceToman.toLocaleString()}</Ltr> {strings.itemCard.toman}
          </div>
        </div>

        <div
          style={{
            height: 6,
            borderRadius: 3,
            background: "var(--surface-1)",
            overflow: "hidden",
          }}
        >
          <div
            style={{
              width: `${progressPct}%`,
              height: "100%",
              background: "var(--accent)",
            }}
          />
        </div>

        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
            <Ltr>{item.ticketsSold}/{item.ticketsTotal}</Ltr> {strings.itemCard.sold}
          </span>
          <button
            aria-label={item.watchlisted ? strings.itemCard.removeFromWatchlist : strings.itemCard.addToWatchlist}
            onClick={(e) => {
              e.stopPropagation();
              onToggleWatchlist?.(item.id);
            }}
            style={{
              background: "none",
              border: "none",
              padding: 4,
              display: "flex",
              color: item.watchlisted ? "var(--text-accent)" : "var(--text-muted)",
            }}
          >
            {item.watchlisted ? (
              <IconHeartFilled size={18} stroke={1.75} />
            ) : (
              <IconHeart size={18} stroke={1.75} />
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
