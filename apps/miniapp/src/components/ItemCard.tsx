// Shared card pattern per design.md "Approved Patterns" (screen 1) — reused as-is on the
// Watchlist screen (8), which is the feed filtered to saved items, not a distinct visual language.
// Scaffold only: static layout, no real image loading, no live countdown/progress logic yet.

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
      <div
        style={{
          aspectRatio: "16 / 10",
          background: "var(--surface-1)",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          color: "var(--text-muted)",
          fontSize: 13,
        }}
      >
        {/* TODO: real photo */}
        photo
      </div>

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
              color: item.watchlisted ? "var(--text-accent)" : "var(--text-muted)",
            }}
          >
            {/* TODO: swap for @tabler/icons-react IconHeart / IconHeartFilled */}
            {item.watchlisted ? "♥" : "♡"}
          </button>
        </div>
      </div>
    </div>
  );
}
