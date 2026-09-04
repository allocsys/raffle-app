// Screen 1 — Marketplace feed. See design.md "Approved Patterns". Scaffold: mock items, no real
// data fetching, watchlist toggle is local-only state (not persisted).
import { useState } from "react";
import { ItemCard, type Item } from "@/components/ItemCard";
import { useLanguage } from "@/lib/i18n";

const MOCK_ITEMS: Item[] = [
  {
    id: "1",
    title: "iPhone 16 Pro",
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
  useLanguage();
  const [items, setItems] = useState(MOCK_ITEMS);

  function toggleWatchlist(id: string) {
    setItems((prev) =>
      prev.map((item) => (item.id === id ? { ...item, watchlisted: !item.watchlisted } : item))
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
