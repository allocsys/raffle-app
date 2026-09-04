// Screen 1 — Marketplace feed. See design.md "Approved Patterns". Scaffold: mock items, no real
// data fetching, watchlist toggle is local-only state (not persisted).
//
// Hero card: docs/index.html's mockup leads with one big featured "hero" card (photo, "ending
// soon" tag, live countdown, progress bar, buy button) above the plain item list. That was missing
// here entirely — this file now picks the most time-sensitive item (soonest endsAt) as the
// featured hero, shows it with a live ticking countdown, and lists the rest below as before so the
// hero item isn't duplicated in the list underneath.
import { useState, useEffect } from "react";
import { ItemCard, ItemImage, type Item } from "@/components/ItemCard";
import { useLanguage, Ltr } from "@/lib/i18n";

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
    endsAt: Date.now() + 1000 * 60 * 60 * 24 * 2, // ~2d out, matches timeLeftLabel above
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
    endsAt: Date.now() + 1000 * 60 * 60 * 5, // ~5h out, matches timeLeftLabel above — most urgent, becomes the hero
    ticketsSold: 480,
    ticketsTotal: 520,
    watchlisted: true,
  },
];

interface FeedProps {
  onSelectItem?: (id: string) => void;
}

interface Winner {
  id: string;
  name: string;
  itemWon: string;
}

const MOCK_WINNERS: Winner[] = [
  { id: "w1", name: "Aria K.", itemWon: "AirPods Pro 2" },
  { id: "w2", name: "Milad R.", itemWon: "Nintendo Switch 2" },
  { id: "w3", name: "Sara T.", itemWon: "Gold coin, 5g" },
];

function WinnerWall({ winners }: { winners: Winner[] }) {
  const { strings } = useLanguage();
  return (
    <div style={{ display: "flex", gap: 10, overflowX: "auto" }}>
      {winners.map((winner) => (
        <div
          key={winner.id}
          style={{
            flexShrink: 0,
            width: 120,
            background: "var(--card)",
            border: "1px solid var(--hairline)",
            borderRadius: 14,
            padding: 10,
          }}
        >
          <div
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              background: "rgba(47,191,143,0.12)",
              color: "var(--teal)",
              fontSize: 10,
              fontWeight: 600,
              padding: "3px 8px",
              borderRadius: 100,
              marginBottom: 8,
            }}
          >
            ● {strings.feed.wonBadge}
          </div>
          <div style={{ fontSize: 12, fontWeight: 500, marginBottom: 2, color: "var(--text-1)" }}>
            {winner.name}
          </div>
          <div style={{ fontSize: 11, color: "var(--text-2)" }}>{winner.itemWon}</div>
        </div>
      ))}
    </div>
  );
}

function pickFeatured(items: Item[]): Item | undefined {
  return items.reduce<Item | undefined>((soonest, item) => {
    if (item.endsAt == null) return soonest;
    if (!soonest || (soonest.endsAt != null && item.endsAt < soonest.endsAt)) return item;
    return soonest;
  }, undefined);
}

function formatHeroCountdown(msRemaining: number): string {
  if (msRemaining <= 0) return "00:00:00";
  const totalSeconds = Math.floor(msRemaining / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return days > 0
    ? `${days}d ${pad(hours)}:${pad(minutes)}:${pad(seconds)}`
    : `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
}

function HeroCard({ item, onSelect }: { item: Item; onSelect?: (id: string) => void }) {
  const { strings } = useLanguage();
  const [msRemaining, setMsRemaining] = useState(() =>
    Math.max(0, (item.endsAt ?? Date.now()) - Date.now())
  );

  useEffect(() => {
    const interval = setInterval(() => {
      setMsRemaining(Math.max(0, (item.endsAt ?? Date.now()) - Date.now()));
    }, 1000);
    return () => clearInterval(interval);
  }, [item.endsAt]);

  const progressPct = Math.min(100, Math.round((item.ticketsSold / item.ticketsTotal) * 100));

  return (
    <div
      style={{
        background: "var(--card)",
        border: "1px solid var(--hairline)",
        borderRadius: "var(--radius-card)",
        overflow: "hidden",
      }}
    >
      <div style={{ position: "relative", height: 190 }}>
        <ItemImage imageUrl={item.imageUrl} title={item.title} iconSize={40} />
        <div
          style={{
            position: "absolute",
            left: 14,
            bottom: 14,
            background: "var(--coral)",
            color: "#3D1206",
            fontFamily: "var(--font-heading)",
            fontSize: 11,
            fontWeight: 600,
            padding: "4px 10px",
            borderRadius: 100,
          }}
        >
          {strings.feed.heroEndingSoon}
        </div>
      </div>

      <div style={{ padding: "16px 18px 18px", display: "flex", flexDirection: "column", gap: 12 }}>
        <div
          style={{ fontFamily: "var(--font-heading)", fontSize: 18, fontWeight: 600, color: "var(--text-1)" }}
        >
          {item.title}
        </div>

        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end" }}>
          <div>
            <div style={{ fontSize: 11, color: "var(--text-3)", marginBottom: 2 }}>{strings.feed.heroTicketPrice}</div>
            <div style={{ fontFamily: "var(--font-heading)", fontSize: 20, fontWeight: 600, color: "var(--gold)", fontVariantNumeric: "tabular-nums" }}>
              <Ltr>${item.priceUsd.toFixed(2)}</Ltr>
            </div>
            <div style={{ fontSize: 12, color: "var(--text-2)", marginTop: 2 }}>
              (<Ltr>{item.priceToman.toLocaleString()}</Ltr> {strings.itemCard.toman})
            </div>
          </div>
          <div style={{ textAlign: "right" }}>
            <div style={{ fontSize: 11, color: "var(--text-3)", marginBottom: 2 }}>{strings.feed.heroDrawIn}</div>
            <div style={{ fontFamily: "var(--font-heading)", fontSize: 20, fontWeight: 600, color: "var(--coral)", fontVariantNumeric: "tabular-nums" }}>
              <Ltr>{formatHeroCountdown(msRemaining)}</Ltr>
            </div>
          </div>
        </div>

        <div>
          <div style={{ height: 6, borderRadius: 100, background: "var(--surface-1, #161327)", overflow: "hidden", marginBottom: 6 }}>
            <div style={{ width: `${progressPct}%`, height: "100%", background: "var(--gold)", borderRadius: 100 }} />
          </div>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: "var(--text-3)" }}>
            <span><Ltr>{item.ticketsSold} / {item.ticketsTotal}</Ltr> {strings.feed.heroTicketsWord}</span>
            <span><Ltr>{item.oddsLabel}</Ltr> {strings.feed.heroOddsWord}</span>
          </div>
        </div>

        <button
          onClick={() => onSelect?.(item.id)}
          style={{
            width: "100%",
            background: "var(--gold)",
            color: "#3D2C05",
            border: "none",
            borderRadius: "var(--radius-sm)",
            padding: 13,
            fontFamily: "var(--font-heading)",
            fontSize: 14,
            fontWeight: 600,
            cursor: "pointer",
          }}
        >
          {strings.feed.heroBuyButton}
        </button>
      </div>
    </div>
  );
}

export function Feed({ onSelectItem }: FeedProps) {
  const { strings } = useLanguage();
  const [items, setItems] = useState(MOCK_ITEMS);

  function toggleWatchlist(id: string) {
    setItems((prev) =>
      prev.map((item) => (item.id === id ? { ...item, watchlisted: !item.watchlisted } : item))
    );
  }

  const featured = pickFeatured(items);
  const restItems = featured ? items.filter((item) => item.id !== featured.id) : items;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16, paddingTop: 16 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <h1 style={{ fontFamily: "var(--font-heading)", fontSize: 22, fontWeight: 700, color: "var(--text-1)", margin: 0 }}>
          {strings.feed.brand}<span style={{ color: "var(--gold)" }}>.</span>
        </h1>
      </div>

      {featured && <HeroCard item={featured} onSelect={onSelectItem} />}

      <div style={{ fontSize: 13, fontFamily: "var(--font-heading)", fontWeight: 600, color: "var(--text-2)", textTransform: "uppercase", letterSpacing: "0.05em" }}>
        {strings.feed.liveNow}
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        {restItems.map((item) => (
          <ItemCard
            key={item.id}
            item={item}
            onSelect={onSelectItem}
            onToggleWatchlist={toggleWatchlist}
          />
        ))}
      </div>

      <div style={{ fontSize: 13, fontFamily: "var(--font-heading)", fontWeight: 600, color: "var(--text-2)", textTransform: "uppercase", letterSpacing: "0.05em" }}>
        {strings.feed.winnerWall}
      </div>

      <WinnerWall winners={MOCK_WINNERS} />
    </div>
  );
}
