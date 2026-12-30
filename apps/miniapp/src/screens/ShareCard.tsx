// Screen 13 — Social share card. Square (1:1) exported image matching how
// Telegram's forward/share sheet previews an inline image. Purchase variant:
// quiet tone, photo + "I just entered to win" + item name + odds. Win variant:
// bg-success block. Brand wordmark bottom-right; no link/QR baked in (the
// link travels as text alongside the image).
//
// PNG export (27 Dec 2026, PR #31 equivalent): the card is redrawn on a
// 1080x1080 canvas with no extra dependency (package-lock unchanged, npm ci
// unaffected), then shared as a File via navigator.share when supported,
// otherwise downloaded as PNG, otherwise text/clipboard fallback. Item image
// is drawn with crossOrigin="anonymous"; if CORS/taint blocks it, the export
// still succeeds with a placeholder panel instead of failing.
import { apiFetch } from "@/lib/api";
import { mediaUrl } from "@/lib/apiBase";
import { normalizeReferral } from "@/lib/contracts";
import { useEffect, useState } from "react";
import { IconPhoto, IconTrophy } from "@tabler/icons-react";
import { ItemImage } from "@/components/ItemCard";
import { useLanguage, OddsText } from "@/lib/i18n";

export type ShareCardStyle = "gold" | "violet" | "teal";
export type ShareCardVariant = "purchase" | "win";

interface ShareCardProps {
  variant: ShareCardVariant;
  itemTitle: string;
  imageUrl?: string;
  oddsDenominator: number;
  onBack?: () => void;
}

export function shareCardFileName(variant: ShareCardVariant, itemTitle: string): string {
  const slug = itemTitle
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return `raffle-${variant}${slug ? `-${slug}` : ""}.png`;
}

/** Greedy word-wrap against a canvas measure function; caps at maxLines with ellipsis. */
export function wrapCanvasText(
  measure: (text: string) => number,
  text: string,
  maxWidth: number,
  maxLines = 3,
): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (measure(candidate) <= maxWidth || !line) {
      line = candidate;
    } else {
      lines.push(line);
      line = word;
      if (lines.length === maxLines) break;
    }
  }
  if (lines.length < maxLines && line) lines.push(line);
  if (lines.length === maxLines) {
    const joined = lines.join(" ");
    if (joined.length < text.length) {
      let last = lines[maxLines - 1];
      while (last && measure(`${last}…`) > maxWidth) last = last.slice(0, -1).trimEnd();
      lines[maxLines - 1] = `${last}…`;
    }
  }
  return lines;
}

async function loadImage(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

export const SHARE_CARD_STYLES: Record<ShareCardStyle, { bg: string; accent: string; muted: string }> = {
  gold: { bg: "#17142b", accent: "#A855F7", muted: "#b8b3d9" },
  violet: { bg: "#1d1438", accent: "#a78bfa", muted: "#c4b5fd" },
  teal: { bg: "#0c2620", accent: "#2fbf8f", muted: "#99d9c3" },
};

export async function renderShareCardPng(opts: {
  variant: ShareCardVariant;
  style?: ShareCardStyle;
  itemTitle: string;
  imageUrl?: string;
  oddsDenominator: number;
  caption: string;
  oddsWord: string;
  brand: string;
}): Promise<Blob | null> {
  const size = 1080;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const isWin = opts.variant === "win";

  const palette = SHARE_CARD_STYLES[opts.style ?? (isWin ? "teal" : "gold")];
  ctx.fillStyle = palette.bg;
  ctx.fillRect(0, 0, size, size);

  if (!isWin && opts.imageUrl) {
    const img = await loadImage(mediaUrl(opts.imageUrl));
    if (img) {
      const panelH = 720;
      const scale = Math.max(size / img.width, panelH / img.height);
      const w = img.width * scale;
      const h = img.height * scale;
      try {
        ctx.drawImage(img, (size - w) / 2, (panelH - h) / 2, w, h);
      } catch {
        // Tainted/blocked image: placeholder panel already painted.
      }
    }
  }
  if (isWin) {
    ctx.fillStyle = palette.accent;
    ctx.font = "700 180px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("🏆", size / 2, 430);
  }

  const textX = 72;
  const maxWidth = size - textX * 2;
  let y = isWin ? 560 : 800;
  ctx.textAlign = isWin ? "center" : "left";
  const x = isWin ? size / 2 : textX;

  ctx.fillStyle = palette.muted;
  ctx.font = "500 44px system-ui, sans-serif";
  ctx.fillText(opts.caption, x, y);
  y += 76;

  ctx.fillStyle = "#ffffff";
  ctx.font = "700 58px system-ui, sans-serif";
  for (const line of wrapCanvasText((t) => ctx.measureText(t).width, opts.itemTitle, maxWidth, 2)) {
    ctx.fillText(line, x, y);
    y += 70;
  }

  if (!isWin) {
    ctx.fillStyle = palette.accent;
    ctx.font = "600 44px system-ui, sans-serif";
    ctx.fillText(`1/${opts.oddsDenominator} ${opts.oddsWord}`, x, y + 6);
  }

  ctx.fillStyle = palette.accent;
  ctx.font = "700 40px system-ui, sans-serif";
  ctx.textAlign = "right";
  ctx.fillText(opts.brand, size - 56, size - 48);

  return new Promise((resolve) => {
    try {
      canvas.toBlob((blob) => resolve(blob), "image/png");
    } catch {
      resolve(null); // tainted canvas
    }
  });
}

export function ShareCard({ variant, itemTitle, imageUrl, oddsDenominator, onBack }: ShareCardProps) {
  const { strings, dir } = useLanguage();
  const isWin = variant === "win";
  const [copied, setCopied] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [style, setStyle] = useState<ShareCardStyle>(isWin ? "teal" : "gold");

  // Fetched ahead of the tap: navigator.share needs the user gesture to be fresh.
  const [link, setLink] = useState("");
  useEffect(() => {
    let cancelled = false;
    apiFetch("/api/referral")
      .then(async (res) => {
        if (!res.ok) return;
        const data = normalizeReferral(await res.json());
        if (!cancelled) setLink(data.referralLink);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleShare() {
    const caption = `${isWin ? strings.share.winCaption : strings.share.purchaseCaption}: ${itemTitle}`;
    const text = link ? `${caption}\n${link}` : caption;
    setExporting(true);
    try {
      const blob = await renderShareCardPng({
        variant,
        style,
        itemTitle,
        imageUrl,
        oddsDenominator,
        caption: isWin ? strings.share.winCaption : strings.share.purchaseCaption,
        oddsWord: strings.share.oddsWord,
        brand: strings.share.brand,
      });
      if (blob) {
        const file = new File([blob], shareCardFileName(variant, itemTitle), {
          type: "image/png",
        });
        const nav = navigator as Navigator & {
          canShare?: (data: { files: File[] }) => boolean;
        };
        if (nav.canShare?.({ files: [file] }) && navigator.share) {
          await navigator.share({ title: strings.share.brand, text, files: [file] });
          return;
        }
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = file.name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        return;
      }
      if (navigator.share) {
        await navigator.share({ title: strings.share.brand, text });
        return;
      }
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Dismissed/blocked -- no false "copied" claim.
    } finally {
      setExporting(false);
    }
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
        style={{
          width: "100%",
          maxWidth: 320,
          aspectRatio: "1 / 1",
          borderRadius: "var(--radius-card)",
          overflow: "hidden",
          position: "relative",
          background: SHARE_CARD_STYLES[style].bg,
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

      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <span style={{ fontSize: 13, color: "var(--text-2)" }}>{strings.share.styleWord}</span>
        {(Object.keys(SHARE_CARD_STYLES) as ShareCardStyle[]).map((key) => (
          <button
            key={key}
            aria-label={key}
            aria-pressed={style === key}
            onClick={() => setStyle(key)}
            style={{
              width: 44,
              height: 44,
              borderRadius: "50%",
              border: style === key ? "3px solid var(--text-1)" : "1px solid var(--hairline)",
              background: `linear-gradient(135deg, ${SHARE_CARD_STYLES[key].bg} 55%, ${SHARE_CARD_STYLES[key].accent})`,
              cursor: "pointer",
            }}
          />
        ))}
      </div>

      <button
        className="btn-gold"
        onClick={handleShare}
        disabled={exporting}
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
          cursor: exporting ? "default" : "pointer",
          opacity: exporting ? 0.7 : 1,
        }}
      >
        {copied ? strings.referral.copied : strings.share.sharePng}
      </button>
    </div>
  );
}
