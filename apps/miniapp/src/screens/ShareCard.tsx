// Screen 13 — Social share card. See design.md pattern notes: the first screen that's an exported
// image, not app UI — square (1:1) aspect ratio, matching how Telegram's forward/share sheet
// previews an inline image. Purchase variant: quiet tone, no celebratory color, photo placeholder +
// "I just entered to win" + item name + odds — a participation claim, stays visually flat like the
// rest of the app's non-outcome states. Win variant: the one place bg-success fills a large block
// instead of just a small badge, reserved for the single unambiguously-good moment. Both carry an
// app/bot wordmark bottom-right. No link/QR baked into the image — the actual item/referral link
// travels as text alongside the image in the share message, not on it.
//
// PNG export + share handoff: the card DOM node below is captured with html-to-image (toPng) into
// a PNG, which is then handed to navigator.share() as a file alongside a caption built from
// strings.share.purchaseCaption/winCaption + itemTitle + the user's own referral link (fetched
// from GET /api/referral, same endpoint Referral.tsx uses -- kept best-effort/non-blocking here:
// if it fails or is slow, sharing still proceeds without the link rather than getting stuck).
// navigator.share with files isn't supported everywhere (notably desktop Telegram / browsers
// without the Web Share Level 2 file support) -- in that case we fall back to triggering a browser
// download of the PNG and copying the caption text to the clipboard (best-effort) so the user can
// still attach both manually. A user-cancelled share (AbortError) is treated as a silent no-op,
// not an error.
//
// Known limitation: if imageUrl's host doesn't send permissive CORS headers, html-to-image can't
// inline the photo into the canvas and export will fail -- surfaced as shareFailed with a retry,
// not a crash. Worth a backend CORS header check if this comes up in practice.
import { useEffect, useRef, useState } from "react";
import { IconPhoto, IconTrophy } from "@tabler/icons-react";
import { ItemImage } from "@/components/ItemCard";
import { useLanguage, OddsText } from "@/lib/i18n";
import { apiFetch } from "@/lib/api";

export type ShareCardVariant = "purchase" | "win";

interface ShareCardProps {
  variant: ShareCardVariant;
  itemTitle: string;
  imageUrl?: string;
  oddsDenominator: number;
  onBack?: () => void;
}

type ShareStatus = "idle" | "preparing" | "downloaded" | "error";

export function ShareCard({ variant, itemTitle, imageUrl, oddsDenominator, onBack }: ShareCardProps) {
  const { strings, dir } = useLanguage();
  const isWin = variant === "win";
  const cardRef = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<ShareStatus>("idle");
  const [referralLink, setReferralLink] = useState<string | null>(null);

  // Best-effort -- the caption still works without a link if this fails or hasn't resolved yet by
  // the time the user taps Share (see buildCaption below).
  useEffect(() => {
    let cancelled = false;
    apiFetch("/api/referral")
      .then((res) => (res.ok ? res.json() : null))
      .then((data: any) => {
        if (!cancelled && data?.referralLink) setReferralLink(data.referralLink);
      })
      .catch(() => {
        // Non-fatal -- see comment above.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  function buildCaption(): string {
    const captionLine = isWin ? strings.share.winCaption : strings.share.purchaseCaption;
    const lines = [`${captionLine} ${itemTitle}`];
    if (referralLink) lines.push(referralLink);
    return lines.join("\n");
  }

  async function handleShare() {
    if (!cardRef.current || status === "preparing") return;
    setStatus("preparing");
    try {
      const { toPng } = await import("html-to-image");
      const dataUrl = await toPng(cardRef.current, { pixelRatio: 3, cacheBust: true });
      const caption = buildCaption();
      const blob = await (await fetch(dataUrl)).blob();
      const file = new File([blob], "sharecard.png", { type: "image/png" });

      const nav = navigator as Navigator & { canShare?: (data?: ShareData) => boolean };
      if (nav.share && nav.canShare?.({ files: [file] })) {
        try {
          await nav.share({ files: [file], text: caption, title: strings.share.brand });
          setStatus("idle");
        } catch (shareErr) {
          // AbortError -- the user closed the native share sheet without picking anything.
          // That's a normal cancellation, not a failure, so it resets quietly with no message.
          if (shareErr instanceof Error && shareErr.name === "AbortError") {
            setStatus("idle");
          } else {
            fallbackToDownload(dataUrl, caption);
          }
        }
      } else {
        fallbackToDownload(dataUrl, caption);
      }
    } catch {
      setStatus("error");
    }
  }

  function fallbackToDownload(dataUrl: string, caption: string) {
    const link = document.createElement("a");
    link.href = dataUrl;
    link.download = "sharecard.png";
    link.click();
    navigator.clipboard?.writeText(caption).catch(() => {
      // Clipboard can be unavailable/blocked -- the download itself still succeeded, so this
      // failure is silent by design (same pattern as Referral.tsx's copy-link handler).
    });
    setStatus("downloaded");
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20, paddingTop: 16, alignItems: "center" }}>
      <button
        onClick={onBack}
        style={{ alignSelf: "flex-start", background: "none", border: "none", color: "var(--text-2)", fontSize: 13, cursor: "pointer", padding: 0 }}
      >
        {dir === "rtl" ? "→" : "←"} {strings.itemDetail.back}
      </button>

      <div
        ref={cardRef}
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
        onClick={handleShare}
        disabled={status === "preparing"}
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
          cursor: status === "preparing" ? "default" : "pointer",
          opacity: status === "preparing" ? 0.7 : 1,
        }}
      >
        {status === "preparing" ? strings.share.preparing : strings.share.shareButton}
      </button>

      {status === "downloaded" && (
        <p role="status" style={{ fontSize: 12, color: "var(--text-2)", textAlign: "center", margin: 0 }}>
          {strings.share.downloadedNotice}
        </p>
      )}
      {status === "error" && (
        <p role="alert" style={{ fontSize: 12, color: "var(--text-2)", textAlign: "center", margin: 0 }}>
          {strings.share.shareFailed}{" "}
          <button
            onClick={handleShare}
            style={{ background: "none", border: "none", color: "var(--gold)", cursor: "pointer", padding: 0, fontSize: 12, fontWeight: 600 }}
          >
            {strings.share.tryAgain}
          </button>
        </p>
      )}
    </div>
  );
}
