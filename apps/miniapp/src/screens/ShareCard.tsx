// Screen 13 — Social share card. See design.md pattern notes: the first screen that's an exported
// image, not app UI — square (1:1) aspect ratio, matching how Telegram's forward/share sheet
// previews an inline image. Purchase variant: quiet tone, no celebratory color, photo placeholder +
// "I just entered to win" + item name + odds — a participation claim, stays visually flat like the
// rest of the app's non-outcome states. Win variant: the one place bg-success fills a large block
// instead of just a small badge, reserved for the single unambiguously-good moment. Both carry an
// app/bot wordmark bottom-right. No link/QR baked into the image — the actual item/referral link
// travels as text alongside the image in the share message, not on it.
// Scaffold: renders the card preview only; actual PNG export (canvas/html-to-image) and the
// Telegram share-sheet handoff aren't wired yet — "Share" is a stub.
import { IconPhoto, IconTrophy } from "@tabler/icons-react";
import { ItemImage } from "@/components/ItemCard";
import { useLanguage, OddsText } from "@/lib/i18n";

export type ShareCardVariant = "purchase" | "win";

interface ShareCardProps {
  variant: ShareCardVariant;
  itemTitle: string;
  imageUrl?: string;
  oddsDenominator: number;
  onBack?: () => void;
}

export function ShareCard({ variant, itemTitle, imageUrl, oddsDenominator, onBack }: ShareCardProps) {
  const { strings, dir } = useLanguage();
  const isWin = variant === "win";

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20, paddingTop: 16, alignItems: "center" }}>
      <button
        onClick={onBack}
        style={{ alignSelf: "flex-start", background: "none", border: "none", color: "var(--text-2)", fontSize: 13, cursor: "pointer", padding: 0 }}
      >
        {dir === "rtl" ? "→" : "←"} {strings.itemDetail.back}
      </button>

      <div
        style={{
          width: "100%",
          maxWidth: 320,
          aspectRatio: "1 / 1",
          borderRadius: "var(--radius-card)",
          overflow: "hidden",
          position: "relative",
          background: isWin ? "var(--bg-success)" : "var(--card)",
          border: "1px solid var(--hairline)",
          display: "flex",
          flexDirection: "column",
        }}
      >
        {isWin ? (
          <div style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 12, padding: 24 }}>
            <IconTrophy size={48} stroke={1.5} color="var(--text-success)" />
            <p style={{ fontSize: 20, fontWeight: 700, color: "var(--text-1)", margin: 0, textAlign: "center" }}>
              {strings.share.winCaption}
            </p>
            <p style={{ fontSize: 15, color: "var(--text-1)", margin: 0, textAlign: "center", fontWeight: 600 }}>{itemTitle}</p>
          </div>
        ) : (
          <>
            <div style={{ flex: 1, position: "relative" }}>
              {imageUrl ? (
                <ItemImage imageUrl={imageUrl} title={itemTitle} iconSize={40} />
              ) : (
                <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--text-3)" }}>
                  <IconPhoto size={40} stroke={1.5} />
                </div>
              )}
            </div>
            <div style={{ padding: 16, display: "flex", flexDirection: "column", gap: 4 }}>
              <p style={{ fontSize: 13, color: "var(--text-2)", margin: 0 }}>{strings.share.purchaseCaption}</p>
              <p style={{ fontSize: 15, fontWeight: 600, color: "var(--text-1)", margin: 0 }}>{itemTitle}</p>
              <p style={{ fontSize: 12, color: "var(--text-2)", margin: 0 }}>
                <OddsText n={oddsDenominator} /> {strings.share.oddsWord}
              </p>
            </div>
          </>
        )}

        <span
          style={{
            position: "absolute",
            bottom: 10,
            insetInlineEnd: 14,
            fontSize: 11,
            fontWeight: 700,
            color: isWin ? "var(--text-success)" : "var(--text-3)",
            opacity: 0.8,
          }}
        >
          {strings.share.brand}
        </span>
      </div>

      <button
        style={{
          width: "100%",
          maxWidth: 320,
          background: "var(--gold)",
          color: "var(--void)",
          border: "none",
          borderRadius: "var(--radius-sm)",
          padding: "14px 0",
          fontSize: 15,
          fontWeight: 700,
          cursor: "pointer",
        }}
      >
        {strings.referral.share}
      </button>
    </div>
  );
}
