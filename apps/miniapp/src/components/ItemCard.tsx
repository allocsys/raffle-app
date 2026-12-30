import { mediaUrl } from "@/lib/apiBase";
import { memo, useState } from "react";
import { IconHeart, IconHeartFilled, IconPhoto, IconShieldCheck } from "@tabler/icons-react";
import type { ItemSponsor } from "@/lib/sponsor";
import { useLanguage, Num, OddsText, Countdown } from "@/lib/i18n";
import { formatGrouped } from "@/lib/wallet";
import { isAlmostFull, progressPct, ticketsLeft } from "@/lib/feed";
import { ProgressBar } from "@/components/ui";
import { haptic } from "@/lib/telegram";
import { useNow } from "@/lib/ticker";
import { finalHourCountdown, FINAL_HOUR_MS } from "@/lib/drawReveal";

export interface Item {
  id: string;
  title: string;
  description?: string;
  imageUrl?: string;
  priceUsd: number;
  /** Fixed toman price; absent on raffles created before it. */
  ticketPriceToman?: number;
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
  /** Sponsored campaign channel (Raffle Hub); null/absent = platform item. */
  sponsor?: ItemSponsor | null;
  /** Prize value held in escrow by the platform. */
  escrowed?: boolean;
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
          src={mediaUrl(imageUrl)}
          alt={title}
          loading="lazy"
          decoding="async"
          sizes="(max-width: 600px) 50vw, 300px"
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

export const ItemCard = memo(function ItemCard({ item, onSelect, onToggleWatchlist }: ItemCardProps) {
  const { strings, language } = useLanguage();
  const pct = progressPct(item);
  const left = ticketsLeft(item);
  const hot = isAlmostFull(item);
  // Shared ticker (item 28): 30s normally, 1s inside the final hour so the
  // E3 mm:ss countdown ticks live (server endsAt is truth, display only).
  const nearEnd = item.endsAt != null && item.endsAt - Date.now() <= FINAL_HOUR_MS + 30_000;
  const now = useNow(nearEnd ? 1000 : 30_000);
  const msRemaining = item.endsAt != null ? Math.max(0, item.endsAt - now) : 0;
  const finalHour = finalHourCountdown(msRemaining);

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
      className="stub"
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
            (<Num>{formatGrouped(item.priceToman, language)}</Num> {strings.itemCard.toman})
          </span>
          {item.category && (
            <span style={{ fontSize: 11, color: "var(--violet-text)", border: "1px solid var(--hairline)", borderRadius: 100, padding: "1px 8px" }}>
              {item.category}
            </span>
          )}
        </div>

        {item.sponsor && <SponsoredRow item={item} />}

        <ProgressBar pct={pct} hot={hot} label={strings.feed.salesProgress} />

        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 12, color: "var(--text-2)", gap: 8 }}>
          <span><OddsText n={item.oddsDenominator} /></span>
          <span style={{ color: hot ? "var(--coral)" : "var(--text-2)", fontWeight: hot ? 700 : 400 }}>
            <Num>{left}</Num> {strings.itemCard.ticketsLeftWord} · <Num>{pct}%</Num>
          </span>
          {item.endsAt != null && msRemaining > 0 && (
            <span style={{ fontVariantNumeric: "tabular-nums", fontWeight: finalHour ? 700 : 400, color: finalHour ? "var(--coral)" : "var(--text-2)" }}>
              {finalHour ? <Num>{finalHour}</Num> : <Countdown msRemaining={msRemaining} common={strings.common} style="words" />}
            </span>
          )}
        </div>
      </div>
    </div>
  );
});

/** Feed sponsored treatment: channel avatar/name, Sponsored label, escrow badge. */
export function SponsorAvatar({ sponsor, size = 22 }: { sponsor: ItemSponsor; size?: number }) {
  const [failed, setFailed] = useState(false);
  const initial = (sponsor.channelTitle ?? sponsor.username ?? "?").charAt(0).toUpperCase();
  if (sponsor.avatarUrl && !failed) {
    return (
      <img
        src={mediaUrl(sponsor.avatarUrl)}
        alt=""
        width={size}
        height={size}
        loading="lazy"
        onError={() => setFailed(true)}
        style={{ width: size, height: size, borderRadius: "50%", objectFit: "cover", flexShrink: 0 }}
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      style={{
        width: size,
        height: size,
        borderRadius: "50%",
        background: "var(--gradient-gold)",
        color: "#3D2C05",
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        fontSize: size * 0.45,
        fontWeight: 800,
        flexShrink: 0,
      }}
    >
      {initial}
    </span>
  );
}

function SponsoredRow({ item }: { item: Item }) {
  const { strings } = useLanguage();
  const sponsor = item.sponsor!;
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", fontSize: 11 }}>
      <SponsorAvatar sponsor={sponsor} />
      <span
        style={{
          color: "var(--text-1)",
          fontWeight: 600,
          maxWidth: 130,
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
        }}
      >
        {sponsor.channelTitle ?? (sponsor.username ? `@${sponsor.username}` : "")}
      </span>
      <span
        style={{
          background: "rgba(124,92,255,0.16)",
          color: "var(--violet-text)",
          fontWeight: 700,
          padding: "2px 8px",
          borderRadius: 100,
        }}
      >
        {strings.itemCard.sponsored}
      </span>
      {item.escrowed && (
        <span
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 3,
            background: "var(--bg-success)",
            color: "var(--teal-text)",
            fontWeight: 700,
            padding: "2px 8px",
            borderRadius: 100,
          }}
        >
          <IconShieldCheck size={12} stroke={2} /> {strings.itemCard.escrowed}
        </span>
      )}
    </div>
  );
}
