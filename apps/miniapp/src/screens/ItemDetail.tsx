// Screen 2 — Item detail. See design.md pattern notes: stat-pair mini-cards (with toman lines per
// batch 4), quantity stepper, full-width CTA with live total, quiet watchlist link below it.
// Scaffold: local qty state only, no purchase call, mock item. Image loading reuses ItemImage
// (screen 1's card component) so both screens share one real <img>/fallback implementation.
import { useState, type CSSProperties } from "react";
import { ItemImage } from "@/components/ItemCard";
import { useLanguage, Ltr } from "@/lib/i18n";

interface ItemDetailProps {
  itemId: string;
  onBack?: () => void;
}

const MOCK = {
  title: "iPhone 16 Pro",
  imageUrl: undefined as string | undefined,
  valueUsd: 999,
  valueToman: 579_000_000,
  ticketUsd: 1,
  ticketToman: 580_000,
  timeLeftLabel: "2d left",
  watchlisted: false,
};

export function ItemDetail({ onBack }: ItemDetailProps) {
  const { strings } = useLanguage();
  const [qty, setQty] = useState(1);
  const [watchlisted, setWatchlisted] = useState(MOCK.watchlisted);
  const total = (qty * MOCK.ticketUsd).toFixed(2);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={{ position: "relative", borderRadius: "var(--radius-card)", overflow: "hidden" }}>
        <ItemImage imageUrl={MOCK.imageUrl} title={MOCK.title} aspectRatio="4 / 3" iconSize={36} />
        <span
          style={{
            position: "absolute",
            top: 10,
            insetInlineEnd: 10,
            background: "var(--bg-accent)",
            color: "var(--text-accent)",
            fontSize: 12,
            padding: "4px 8px",
            borderRadius: "var(--radius-sm)",
          }}
        >
          {MOCK.timeLeftLabel}
        </span>
      </div>

      <h2 style={{ fontSize: 18, fontWeight: 500, margin: 0 }}>{MOCK.title}</h2>

      <div style={{ display: "flex", gap: 12 }}>
        <StatPair
          label={strings.itemDetail.itemValue}
          usd={MOCK.valueUsd}
          toman={MOCK.valueToman}
          tomanLabel={strings.itemDetail.toman}
        />
        <StatPair
          label={strings.itemDetail.perTicket}
          usd={MOCK.ticketUsd}
          toman={MOCK.ticketToman}
          tomanLabel={strings.itemDetail.toman}
        />
      </div>

      <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 20 }}>
        <button onClick={() => setQty((q) => Math.max(1, q - 1))} style={stepperBtn}>
          −
        </button>
        <span style={{ fontSize: 18, fontWeight: 500, minWidth: 24, textAlign: "center" }}>
          <Ltr>{qty}</Ltr>
        </span>
        <button onClick={() => setQty((q) => q + 1)} style={stepperBtn}>
          +
        </button>
      </div>

      <button
        style={{
          background: "var(--accent)",
          color: "#fff",
          border: "none",
          borderRadius: "var(--radius-sm)",
          padding: "14px 0",
          fontSize: 15,
          fontWeight: 500,
        }}
      >
        {strings.itemDetail.buyLabel(qty)} · <Ltr>${total}</Ltr>
      </button>

      <button
        onClick={() => setWatchlisted((w) => !w)}
        style={{ background: "none", border: "none", color: "var(--text-secondary)", fontSize: 13 }}
      >
        {watchlisted ? strings.itemDetail.removeFromWatchlist : strings.itemDetail.addToWatchlist}
      </button>

      <button onClick={onBack} style={{ background: "none", border: "none", color: "var(--text-muted)", fontSize: 13 }}>
        {strings.itemDetail.back}
      </button>
    </div>
  );
}

function StatPair({
  label,
  usd,
  toman,
  tomanLabel,
}: {
  label: string;
  usd: number;
  toman: number;
  tomanLabel: string;
}) {
  return (
    <div style={{ flex: 1, background: "var(--surface-1)", borderRadius: "var(--radius-sm)", padding: 12 }}>
      <p style={{ fontSize: 12, color: "var(--text-secondary)", margin: 0 }}>{label}</p>
      <p style={{ fontSize: 15, fontWeight: 500, margin: "2px 0 0" }}>
        <Ltr>${usd.toLocaleString()}</Ltr>
      </p>
      <p style={{ fontSize: 12, color: "var(--text-muted)", margin: "2px 0 0" }}>
        ≈ <Ltr>{toman.toLocaleString()}</Ltr> {tomanLabel}
      </p>
    </div>
  );
}

const stepperBtn: CSSProperties = {
  width: 36,
  height: 36,
  borderRadius: "50%",
  border: "1px solid var(--border)",
  background: "var(--surface-2)",
  fontSize: 18,
};
