// Screen 2 — Item detail. See design.md pattern notes: stat-pair mini-cards (with toman lines per
// batch 4), quantity stepper, full-width CTA with live total, quiet watchlist link below it.
// Scaffold: local qty state only, no purchase call, mock item.
import { useState, type CSSProperties } from "react";

interface ItemDetailProps {
  itemId: string;
  onBack?: () => void;
}

const MOCK = {
  title: "iPhone 16 Pro",
  valueUsd: 999,
  valueToman: 579_000_000,
  ticketUsd: 1,
  ticketToman: 580_000,
  timeLeftLabel: "2d left",
  watchlisted: false,
};

export function ItemDetail({ onBack }: ItemDetailProps) {
  const [qty, setQty] = useState(1);
  const [watchlisted, setWatchlisted] = useState(MOCK.watchlisted);
  const total = (qty * MOCK.ticketUsd).toFixed(2);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div
        style={{
          position: "relative",
          aspectRatio: "4 / 3",
          background: "var(--surface-1)",
          borderRadius: "var(--radius-card)",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          color: "var(--text-muted)",
        }}
      >
        photo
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
        <StatPair label="Item value" usd={MOCK.valueUsd} toman={MOCK.valueToman} />
        <StatPair label="Per ticket" usd={MOCK.ticketUsd} toman={MOCK.ticketToman} />
      </div>

      <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 20 }}>
        <button onClick={() => setQty((q) => Math.max(1, q - 1))} style={stepperBtn}>
          −
        </button>
        <span style={{ fontSize: 18, fontWeight: 500, minWidth: 24, textAlign: "center" }}>
          {qty}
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
        Buy {qty} ticket{qty > 1 ? "s" : ""} · ${total}
      </button>

      <button
        onClick={() => setWatchlisted((w) => !w)}
        style={{ background: "none", border: "none", color: "var(--text-secondary)", fontSize: 13 }}
      >
        {watchlisted ? "♥ Remove from watchlist" : "♡ Add to watchlist"}
      </button>

      <button onClick={onBack} style={{ background: "none", border: "none", color: "var(--text-muted)", fontSize: 13 }}>
        Back
      </button>
    </div>
  );
}

function StatPair({ label, usd, toman }: { label: string; usd: number; toman: number }) {
  return (
    <div style={{ flex: 1, background: "var(--surface-1)", borderRadius: "var(--radius-sm)", padding: 12 }}>
      <p style={{ fontSize: 12, color: "var(--text-secondary)", margin: 0 }}>{label}</p>
      <p style={{ fontSize: 15, fontWeight: 500, margin: "2px 0 0" }}>${usd.toLocaleString()}</p>
      <p style={{ fontSize: 12, color: "var(--text-muted)", margin: "2px 0 0" }}>
        ≈ {toman.toLocaleString()} toman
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
