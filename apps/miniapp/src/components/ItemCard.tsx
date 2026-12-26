import { useEffect, useState } from "react";
import { IconHeart, IconHeartFilled, IconPhoto } from "@tabler/icons-react";
import { useLanguage, Num, OddsText, Countdown } from "@/lib/i18n";
import { isAlmostFull, progressPct, ticketsLeft } from "@/lib/feed";
import { ProgressBar } from "@/components/ui";
import { haptic } from "@/lib/telegram";

export interface Item {
  id: string;
  title: string;
  description?: string;
  imageUrl?: string;
  priceUsd: number;
  priceToman: number;
  oddsDenominator: number;
  timeLeftLabel: string;
  /** Optional live-countdown deadline (ms epoch). If present, screens may show a ticking
   * countdown instead of the static timeLeftLabel — e.g. Feed's hero card. timeLeftLabel is
   * always kept as the non-JS fallback/display default for plain ItemCard list rows. */
  endsAt?: number;
  ticketsSold: number;
  ticketsTotal: number;
  watchlisted: boolean;
  isPaused?: boolean;
  status?: string;
  valueUsd?: number;
  /** Ticket-count floor below which the draw rerolls instead of completing. */
  rerollThreshold?: number;
  /** Published hash of the draw seed, committed before the draw (fairness). */
  drawSeedHash?: string;
  category?: string;
}

interface ItemCardProps {
  item: Item;
  onSelect?: (id: string) => void;
  onToggleWatchlist?: (id: string) => void;
}

export function ItemImage({
  imageUrl,
  title,
  iconSize = 28,
}: {
  imageUrl?: string;
  title: string;
  iconSize?: number;
}) {
  const [status, setStatus] = useState<"loading" | "loaded" | "error">(imageUrl ? "loading" : "error");

  return (
    <div
      style={{
        position: "relative",
        width: "100%",
        height: "100%",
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
            color: "var(--text-3)",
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
  const pct = progressPct(item);
  const left = ticketsLeft(item);
  const hot = isAlmostFull(item);
  const [msRemaining, setMsRemaining] = useState(() =>
    item.endsAt != null ? Math.max(0, item.endsAt - Date.now()) : 0,
  );
  useEffect(() => {
    if (item.endsAt == null) return;
    const tick = () => setMsRemaining(Math.max(0, item.endsAt! - Date.now()));
    tick();
    // Minute cadence on list rows; the hero/detail tick every second.
    const interval = setInterval(tick, 30_000);
    return () => clearInterval(interval);
  }, [item.endsAt]);

  return (
    <div
      onClick={() => {
        haptic("tap");
        onSelect?.(item.id);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect?.(item.id);
        }
      }}
      role="button"
      tabIndex={0}
      aria-label={item.title}
      className="stub screen-enter"
    >
      <div className="stub-photo">
        <ItemImage imageUrl={item.imageUrl} title={item.title} />
        {hot && (
          <span
            style={{
              position: "absolute",
              insetInlineStart: 6,
              bottom: 6,
              background: "var(--coral)",
              color: "#3D1206",
              fontSize: 10,
              fontWeight: 700,
              padding: "2px 7px",
              borderRadius: 100,
            }}
          >
            {strings.itemCard.almostFull}
          </span>
        )}
      </div>

      <div className="stub-perf" />

      <div className="stub-info">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
          <span style={{ fontFamily: "var(--font-heading)", fontSize: 15, fontWeight: 600, color: "var(--text-1)", lineHeight: 1.25 }}>
            {item.title}
          </span>
          <button
            aria-label={item.watchlisted ? strings.itemCard.removeFromWatchlist : strings.itemCard.addToWatchlist}
            aria-pressed={item.watchlisted}
            onClick={(e) => {
              e.stopPropagation();
              haptic("select");
              onToggleWatchlist?.(item.id);
            }}
            style={{
              background: "none",
              border: "none",
              minWidth: 44,
              minHeight: 44,
              margin: "-10px -12px -10px 0",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              cursor: "pointer",
              color: item.watchlisted ? "var(--gold)" : "var(--text-3)",
              flexShrink: 0,
            }}
          >
            {item.watchlisted ? (
              <IconHeartFilled size={20} stroke={1.75} />
            ) : (
              <IconHeart size={20} stroke={1.75} />
            )}
          </button>
        </div>

        <div style={{ display: "flex", alignItems: "baseline", gap: 6, flexWrap: "wrap" }}>
          <span style={{ fontSize: 15, fontWeight: 700, color: "var(--gold)" }}>
            <Num>${item.priceUsd.toFixed(2)}</Num>
          </span>
          <span style={{ fontSize: 12, color: "var(--text-2)" }}>
            (<Num>{item.priceToman.toLocaleString()}</Num> {strings.itemCard.toman})
          </span>
          {item.category && (
            <span style={{ fontSize: 11, color: "var(--violet)", border: "1px solid var(--hairline)", borderRadius: 100, padding: "1px 8px" }}>
              {item.category}
            </span>
          )}
        </div>

        <ProgressBar pct={pct} hot={hot} />

        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 12, color: "var(--text-2)", gap: 8 }}>
          <span><OddsText n={item.oddsDenominator} /></span>
          <span style={{ color: hot ? "var(--coral)" : "var(--text-2)", fontWeight: hot ? 700 : 400 }}>
            <Num>{left}</Num> {strings.itemCard.ticketsLeftWord} · <Num>{pct}%</Num>
          </span>
          {item.endsAt != null && msRemaining > 0 && (
            <span style={{ fontVariantNumeric: "tabular-nums", color: msRemaining < 3600_000 ? "var(--coral)" : "var(--text-2)" }}>
              <Countdown msRemaining={msRemaining} common={strings.common} style="words" />
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
