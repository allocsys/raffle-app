// Screen 1 — Marketplace feed. See design.md "Approved Patterns". Scaffold: mock items, no real
// data fetching, watchlist toggle is local-only state (not persisted).
import { useState } from "react";
import { ItemCard, type Item } from "@/components/ItemCard";

const MOCK_ITEMS: Item[] = [
  {
    id: "1",
    title: "iPhone 16 Pro",
    imageUrl:
      "https://images.unsplash.com/photo-1592286927505-1def25115481?w=640&h=400&fit=crop",
    priceUsd: 1,
    priceToman: 580_000,
    oddsLabel: "1 in 850",
    timeLeftLabel: "2d left",
    ticketsSold: 620,
    ticketsTotal: 850,
    watchlisted: false,
  },
  {
    id: "2",
    title: "PS5 Pro bundle",
    // Intentionally left without an imageUrl to exercise ItemImage's no-photo fallback state too.
    priceUsd: 1,
    priceToman: 580_000,
    oddsLabel: "1 in 520",
    timeLeftLabel: "5h left",
    ticketsSold: 480,
    ticketsTotal: 520,
    watchlisted: true,
  },
];

interface FeedProps {
  onSelectItem?: (id: string) => void;
}

export function Feed({ onSelectItem }: FeedProps) {
  const [items, setItems] = useState(MOCK_ITEMS);

  function toggleWatchlist(id: string) {
    setItems((prev) =>
      prev.map((item) => (item.id === id ? { ...item, watchlisted: !item.watchlisted } : item))
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16, paddingTop: 16 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <h1 style={{ fontFamily: "var(--font-heading)", fontSize: 22, fontWeight: 700, color: "var(--text-1)", margin: 0 }}>
          Raffle<span style={{ color: "var(--gold)" }}>.</span>
        </h1>
      </div>

      <div style={{ fontSize: 13, fontFamily: "var(--font-heading)", fontWeight: 600, color: "var(--text-2)", textTransform: "uppercase", letterSpacing: "0.05em" }}>
        Live now
      </div>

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
    </div>
  );
}
