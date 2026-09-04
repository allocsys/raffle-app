// Screen 8 — Watchlist. Reuses the Feed's card pattern exactly per design.md; the only difference
// is the filtered dataset and the filled-heart affordance (handled inside ItemCard by `watchlisted`)
// plus an empty state per design.md's CDS empty-state convention. Scaffold: mock data only.
import { useState } from "react";
import { IconHeart } from "@tabler/icons-react";
import { ItemCard, type Item } from "@/components/ItemCard";
import { useLanguage } from "@/lib/i18n";

const MOCK_WATCHLISTED: Item[] = [
  {
    id: "2",
    title: "PS5 Pro bundle",
    priceUsd: 1,
    priceToman: 580_000,
    oddsLabel: "1 in 520",
    timeLeftLabel: "5h left",
    ticketsSold: 480,
    ticketsTotal: 520,
    watchlisted: true,
  },
];

interface WatchlistProps {
  onSelectItem?: (id: string) => void;
  onNavigateToFeed?: () => void;
}

export function Watchlist({ onSelectItem, onNavigateToFeed }: WatchlistProps) {
  const { strings } = useLanguage();
  const [items, setItems] = useState(MOCK_WATCHLISTED);

  function toggleWatchlist(id: string) {
    setItems((prev) => prev.filter((item) => item.id !== id));
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16, paddingTop: 16 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <h1 style={{ fontFamily: "var(--font-heading)", fontSize: 22, fontWeight: 700, color: "var(--text-1)", margin: 0 }}>
          {strings.watchlist.title}<span style={{ color: "var(--gold)" }}>.</span>
        </h1>
      </div>

      <div style={{ fontSize: 13, fontFamily: "var(--font-heading)", fontWeight: 600, color: "var(--text-2)", textTransform: "uppercase", letterSpacing: "0.05em" }}>
        {strings.watchlist.savedLabel}
      </div>

      {items.length === 0 ? (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            textAlign: "center",
            gap: 8,
            padding: "48px 16px",
            color: "var(--text-3)",
          }}
        >
          <IconHeart size={28} stroke={1.5} />
          <p style={{ fontSize: 15, fontWeight: 500, color: "var(--text-1)", margin: 0 }}>
            {strings.watchlist.emptyHeadline}
          </p>
          <p style={{ fontSize: 13, margin: 0 }}>{strings.watchlist.emptyBody}</p>
          <button
            onClick={onNavigateToFeed}
            style={{ background: "none", border: "none", color: "var(--gold)", fontSize: 13, cursor: "pointer", fontWeight: 600 }}
          >
            {strings.watchlist.browseFeed}
          </button>
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          {items.map((item) => (
            <ItemCard
              key={item.id}
              item={item}
              onSelect={onSelectItem}
              onToggleWatchlist={toggleWatchlist}
            />
          ))}
        </div>
      )}
    </div>
  );
}
