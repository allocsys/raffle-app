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

  if (items.length === 0) {
    return (
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          textAlign: "center",
          gap: 8,
          padding: "48px 16px",
          color: "var(--text-muted)",
        }}
      >
        <IconHeart size={28} stroke={1.5} />
        <p style={{ fontSize: 15, fontWeight: 500, color: "var(--text-primary)", margin: 0 }}>
          {strings.watchlist.emptyHeadline}
        </p>
        <p style={{ fontSize: 13, margin: 0 }}>{strings.watchlist.emptyBody}</p>
        <button
          onClick={onNavigateToFeed}
          style={{ background: "none", border: "none", color: "var(--text-accent)", fontSize: 13 }}
        >
          {strings.watchlist.browseFeed}
        </button>
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {items.map((item) => (
        <ItemCard
          key={item.id}
          item={item}
          onSelect={onSelectItem}
          onToggleWatchlist={toggleWatchlist}
        />
      ))}
    </div>
  );
}
