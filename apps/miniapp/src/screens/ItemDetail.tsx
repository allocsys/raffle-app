// Screen 2 — Item detail. See design.md pattern notes: hero rounded photo area at top,
// title in Sora font, gold progress bar, stat row (price and time-left), full-width gold CTA
// button with var(--gold). Keep all existing quantity stepper and purchase logic completely intact.
//
// Countdown: docs/index.html's mockup has a live setInterval countdown. This screen now mirrors
// that with a real ticking countdown derived from MOCK.endsAt, styled in --coral like the mockup.
// timeLeftLabel is kept as a static fallback string (used only if endsAt is ever absent) — nothing
// elsewhere in the codebase reads either field, so this doesn't affect Feed/Watchlist's own Item type.
import { useState, useEffect, type CSSProperties } from "react";
import { ItemImage } from "@/components/ItemCard";
import { useLanguage, Ltr } from "@/lib/i18n";
import type { OutcomeVariant } from "@/screens/Outcome";
import type { ShareCardVariant } from "@/screens/ShareCard";

interface ItemDetailProps {
  itemId: string;
  onBack?: () => void;
  /** Dev-only preview hooks for screens 12/13 (Outcome, ShareCard), which have no real trigger yet
   * — no backend draw-resolution or purchase-confirmation event exists to fire them from. Same
   * situation Draw (screen 3) was already in before this batch: built, but not reachable from any
   * real user action. Remove once those events exist and can drive real navigation instead. */
  onPreviewOutcome?: (variant: OutcomeVariant) => void;
  onPreviewShare?: (variant: ShareCardVariant) => void;
}

const MOCK = {
  title: "iPhone 16 Pro",
  imageUrl: "https://images.unsplash.com/photo-1512941937669-90a1b58e7e9c?auto=format&fit=crop&w=800&q=80" as string | undefined,
  priceUsd: 1,
  priceToman: 580_000,
  oddsLabel: "1 in 850",
  timeLeftLabel: "2d left",
  endsAt: Date.now() + 1000 * 60 * 60 * (24 * 2 + 14), // ~2d 14h out, matches timeLeftLabel above
  ticketsSold: 620,
  ticketsTotal: 850,
  watchlisted: false,
};

function formatCountdown(msRemaining: number): string {
  if (msRemaining <= 0) return "Ended";
  const totalSeconds = Math.floor(msRemaining / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (days > 0) return `${days}d ${hours}h left`;
  if (hours > 0) return `${hours}h ${minutes}m left`;
  return `${minutes}m ${seconds}s left`;
}

export function ItemDetail({ onBack, onPreviewOutcome, onPreviewShare }: ItemDetailProps) {
  const { strings, dir } = useLanguage();
  const [qty, setQty] = useState(1);
  const [watchlisted, setWatchlisted] = useState(MOCK.watchlisted);
  const [msRemaining, setMsRemaining] = useState(() => Math.max(0, MOCK.endsAt - Date.now()));

  useEffect(() => {
    const interval = setInterval(() => {
      setMsRemaining(Math.max(0, MOCK.endsAt - Date.now()));
    }, 1000);
    return () => clearInterval(interval);
  }, []);

  const total = (qty * MOCK.priceUsd).toFixed(2);
  const progressPct = Math.min(100, Math.round((MOCK.ticketsSold / MOCK.ticketsTotal) * 100));
  const countdownLabel = formatCountdown(msRemaining);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20, paddingTop: 16 }}>
      <button
        onClick={onBack}
        style={{ background: "none", border: "none", color: "var(--text-2)", fontSize: 13, cursor: "pointer", padding: 0, textAlign: "left", width: "fit-content" }}
      >
        {dir === "rtl" ? "→" : "←"} {strings.itemDetail.back}
      </button>

      <div style={{ position: "relative", aspectRatio: "16 / 10", borderRadius: "var(--radius-card)", overflow: "hidden", border: "1px solid var(--hairline)" }}>
        <ItemImage imageUrl={MOCK.imageUrl} title={MOCK.title} iconSize={40} />
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <h2 style={{ fontFamily: "var(--font-heading)", fontSize: 20, fontWeight: 700, color: "var(--text-1)", margin: 0, lineHeight: 1.25 }}>
          {MOCK.title}
        </h2>
        <div style={{ display: "flex", alignItems: "baseline", gap: 6 }}>
          <span style={{ fontSize: 18, fontWeight: 700, color: "var(--gold)" }}>
            <Ltr>${MOCK.priceUsd.toFixed(2)}</Ltr>
          </span>
          <span style={{ fontSize: 13, color: "var(--text-2)" }}>
            ({<Ltr>{MOCK.priceToman.toLocaleString()}</Ltr>} {strings.itemCard.toman} {strings.itemCard.perTicket})
          </span>
        </div>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 8, background: "var(--card)", border: "1px solid var(--hairline)", borderRadius: "var(--radius-card)", padding: 16 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 13, color: "var(--text-2)" }}>
          <span><Ltr>{MOCK.oddsLabel}</Ltr></span>
          <span style={{ color: "var(--coral)", fontWeight: 600, fontVariantNumeric: "tabular-nums" }}>
            <Ltr>{countdownLabel}</Ltr>
          </span>
        </div>

        <div
          style={{
            height: 8,
            borderRadius: 4,
            background: "var(--surface-1)",
            overflow: "hidden",
          }}
        >
          <div
            style={{
              width: `${progressPct}%`,
              height: "100%",
              background: "var(--gold)",
            }}
          />
        </div>

        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 12, color: "var(--text-2)" }}>
          <span><Ltr>{MOCK.ticketsSold}/{MOCK.ticketsTotal}</Ltr> {strings.itemCard.sold}</span>
          <span>{progressPct}%</span>
        </div>
      </div>

      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", background: "var(--card)", border: "1px solid var(--hairline)", borderRadius: "var(--radius-card)", padding: "12px 16px" }}>
        <span style={{ fontSize: 14, fontWeight: 600, color: "var(--text-1)" }}>{strings.itemDetail.quantity}</span>
        <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
          <button onClick={() => setQty((q) => Math.max(1, q - 1))} style={stepperBtn}>
            −
          </button>
          <span style={{ fontSize: 16, fontWeight: 600, color: "var(--text-1)", minWidth: 20, textAlign: "center" }}>
            <Ltr>{qty}</Ltr>
          </span>
          <button onClick={() => setQty((q) => q + 1)} style={stepperBtn}>
            +
          </button>
        </div>
      </div>

      <button
        style={{
          background: "var(--gold)",
          color: "var(--void)",
          border: "none",
          borderRadius: "var(--radius-sm)",
          padding: "16px 0",
          fontSize: 16,
          fontWeight: 700,
          cursor: "pointer",
          boxShadow: "0 4px 12px rgba(245, 185, 53, 0.2)",
        }}
      >
        {strings.itemDetail.buyWord} <Ltr>{qty}</Ltr> {qty > 1 ? strings.itemDetail.ticketsWord : strings.itemDetail.ticketWord} · <Ltr>${total}</Ltr>
      </button>

      <button
        onClick={() => setWatchlisted((w) => !w)}
        style={{ background: "none", border: "none", color: "var(--text-2)", fontSize: 13, cursor: "pointer", textAlign: "center" }}
      >
        {watchlisted ? strings.itemDetail.removeFromWatchlist : strings.itemDetail.addToWatchlist}
      </button>

      {(onPreviewOutcome || onPreviewShare) && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, borderTop: "1px dashed var(--hairline)", paddingTop: 12 }}>
          <span style={{ width: "100%", fontSize: 11, color: "var(--text-3)" }}>Dev preview (no real trigger yet):</span>
          {onPreviewOutcome && (
            <>
              <DevPreviewButton label="Refund outcome" onClick={() => onPreviewOutcome("refund")} />
              <DevPreviewButton label="Reroll outcome" onClick={() => onPreviewOutcome("reroll")} />
            </>
          )}
          {onPreviewShare && (
            <>
              <DevPreviewButton label="Share (purchase)" onClick={() => onPreviewShare("purchase")} />
              <DevPreviewButton label="Share (win)" onClick={() => onPreviewShare("win")} />
            </>
          )}
        </div>
      )}
    </div>
  );
}

function DevPreviewButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      style={{
        background: "var(--surface-1)",
        border: "1px solid var(--hairline)",
        borderRadius: "var(--radius-sm)",
        padding: "6px 10px",
        fontSize: 11,
        color: "var(--text-2)",
        cursor: "pointer",
      }}
    >
      {label}
    </button>
  );
}

const stepperBtn: CSSProperties = {
  width: 36,
  height: 36,
  borderRadius: "50%",
  border: "1px solid var(--hairline)",
  background: "var(--surface-1)",
  color: "var(--text-1)",
  fontSize: 18,
  cursor: "pointer",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
};
