import { useState } from "react";
import { IconHeart, IconHeartFilled, IconPhoto } from "@tabler/icons-react";
import { useLanguage, Num, OddsText } from "@/lib/i18n";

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
  const progressPct = Math.min(100, Math.round((item.ticketsSold / item.ticketsTotal) * 100));

  return (
    <div
      onClick={() => onSelect?.(item.id)}
      className="stub"
    >
      <div className="stub-photo">
        <ItemImage imageUrl={item.imageUrl} title={item.title} />
      </div>

      <div className="stub-perf" />

      <div className="stub-info">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
          <span style={{ fontFamily: "var(--font-heading)", fontSize: 15, fontWeight: 600, color: "var(--text-1)", lineHeight: 1.25 }}>
            {item.title}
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
              padding: 0,
              display: "flex",
              cursor: "pointer",
              color: item.watchlisted ? "var(--gold)" : "var(--text-3)",
              flexShrink: 0,
            }}
          >
            {item.watchlisted ? (
              <IconHeartFilled size={18} stroke={1.75} />
            ) : (
              <IconHeart size={18} stroke={1.75} />
            )}
          </button>
        </div>

        <div style={{ display: "flex", alignItems: "baseline", gap: 6 }}>
          <span style={{ fontSize: 14, fontWeight: 700, color: "var(--gold)" }}>
            <Num>${item.priceUsd.toFixed(2)}</Num>
          </span>
          <span style={{ fontSize: 12, color: "var(--text-2)" }}>
            (<Num>{item.priceToman.toLocaleString()}</Num> {strings.itemCard.toman})
          </span>
        </div>

        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 12, color: "var(--text-2)" }}>
          <span><OddsText n={item.oddsDenominator} /></span>
          <span><Num>{`${item.ticketsSold}/${item.ticketsTotal}`}</Num> {strings.itemCard.sold} (<Num>{progressPct}%</Num>)</span>
        </div>
      </div>
    </div>
  );
}
