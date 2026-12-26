import { useState, useEffect } from "react";
import { ItemCard, ItemImage, type Item } from "@/components/ItemCard";
import { useLanguage, Num, OddsText, Countdown } from "@/lib/i18n";
import { apiFetch } from "@/lib/api";
import { normalizeWinners } from "@/lib/contracts";

interface FeedProps {
  items: Item[];
  loading: boolean;
  error: boolean;
  onToggleWatchlist: (id: string) => void;
  onSelectItem?: (id: string) => void;
}

interface Winner {
  id: string;
  name: string;
  itemWon: string;
}

// Winner wall shows a first name only -- never a raw Telegram id or full name
// (26 Dec 2026 audit: winner endpoints exposed winner identity).
export function maskWinnerName(name: string): string {
  const trimmed = (name ?? "").trim();
  if (!trimmed || /^#?\d+$/.test(trimmed)) return "";
  const [first, ...rest] = trimmed.split(/\s+/);
  return rest.length > 0 ? `${first} ${rest[0].charAt(0)}.` : first;
}

function WinnerWall() {
  const { strings } = useLanguage();
  const [winners, setWinners] = useState<Winner[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    apiFetch("/api/winners")
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = normalizeWinners(await res.json().catch(() => null));
        if (!cancelled) {
          setWinners(data.map((w) => ({ ...w, name: maskWinnerName(w.name) })));
          setLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setError(true);
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (loading) {
    return (
      <div style={{ fontSize: 12, color: "var(--text-2)", padding: "8px 0" }}>
        {strings.feed.loading}
      </div>
    );
  }

  if (error || winners.length === 0) {
    return null;
  }

  return (
    <div style={{ display: "flex", gap: 10, overflowX: "auto" }}>
      {winners.filter((w) => w.name).map((winner) => (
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
          <div style={{ fontSize: 12, fontWeight: 500, marginBottom: 2, color: "var(--text-1)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {winner.name}
          </div>
          <div style={{ fontSize: 11, color: "var(--text-2)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{winner.itemWon}</div>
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
              <Num>${item.priceUsd.toFixed(2)}</Num>
            </div>
            <div style={{ fontSize: 12, color: "var(--text-2)", marginTop: 2 }}>
              (<Num>{item.priceToman.toLocaleString()}</Num> {strings.itemCard.toman})
            </div>
          </div>
          <div style={{ textAlign: "end" }}>
            <div style={{ fontSize: 11, color: "var(--text-3)", marginBottom: 2 }}>{strings.feed.heroDrawIn}</div>
            <div style={{ fontFamily: "var(--font-heading)", fontSize: 20, fontWeight: 600, color: "var(--coral)", fontVariantNumeric: "tabular-nums" }}>
              <Countdown msRemaining={msRemaining} common={strings.common} style="clock" />
            </div>
          </div>
        </div>

        <div>
          <div style={{ height: 6, borderRadius: 100, background: "var(--surface-1, #161327)", overflow: "hidden", marginBottom: 6 }}>
            <div style={{ width: `${progressPct}%`, height: "100%", background: "var(--gold)", borderRadius: 100 }} />
          </div>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: "var(--text-3)" }}>
            <span><Num>{`${item.ticketsSold} / ${item.ticketsTotal}`}</Num> {strings.feed.heroTicketsWord}</span>
            <span><OddsText n={item.oddsDenominator} /> {strings.feed.heroOddsWord}</span>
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

export function isPurchasable(item: Item, now: number = Date.now()): boolean {
  if (item.isPaused) return false;
  if (item.status && item.status !== "open") return false;
  if (item.endsAt != null && item.endsAt <= now) return false;
  if (item.ticketsSold >= item.ticketsTotal) return false;
  return true;
}

export function Feed({ items, loading, error, onToggleWatchlist, onSelectItem }: FeedProps) {
  const { strings } = useLanguage();

  // Expired / closed / paused / sold-out items must not sit in the feed looking
  // purchasable until a backend cron flips them (audit P2).
  const liveItems = items.filter((item) => isPurchasable(item));
  const featured = pickFeatured(liveItems);
  const restItems = featured ? liveItems.filter((item) => item.id !== featured.id) : liveItems;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16, paddingTop: 16 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <h1 style={{ fontFamily: "var(--font-heading)", fontSize: 22, fontWeight: 700, color: "var(--text-1)", margin: 0 }}>
          {strings.feed.brand}<span style={{ color: "var(--gold)" }}>.</span>
        </h1>
      </div>

      {loading && (
        <div style={{ display: "flex", justifyContent: "center", padding: "40px 0", color: "var(--text-2)" }}>
          {strings.feed.loading}
        </div>
      )}

      {!loading && error && (
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 6, padding: "40px 0 20px", color: "var(--text-2)", textAlign: "center" }}>
          <div>{strings.feed.loadError}</div>
        </div>
      )}

      {!loading && !error && liveItems.length === 0 && (
        <div style={{ display: "flex", justifyContent: "center", padding: "40px 0 20px", color: "var(--text-2)", textAlign: "center" }}>
          {strings.feed.empty}
        </div>
      )}

      {!loading && !error && liveItems.length > 0 && (
        <>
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
                onToggleWatchlist={onToggleWatchlist}
              />
            ))}
          </div>
        </>
      )}

      <div style={{ fontSize: 13, fontFamily: "var(--font-heading)", fontWeight: 600, color: "var(--text-2)", textTransform: "uppercase", letterSpacing: "0.05em" }}>
        {strings.feed.winnerWall}
      </div>

      <WinnerWall />
    </div>
  );
}
