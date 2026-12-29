// Raffle Hub E4/E7 sponsor polish UI: campaign template picker, share kit
// panel (ready post text + generated share image), sponsor analytics, and
// the channel-posts opt-in toggle. Pure logic/normalizers live in
// lib/sponsorPolish.ts; SponsorHub wires these into CampaignForm /
// CampaignCard. Nothing here posts or shares without a sponsor tap.
import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { IconCheck, IconCopy, IconPhoto, IconShare } from "@tabler/icons-react";
import { SectionHeader } from "@/components/ui";
import { apiFetch } from "@/lib/api";
import { LANGUAGE_LIST, LANGUAGES, Num, useLanguage, type Language, type Strings } from "@/lib/i18n";
import type { SponsorCampaign, SponsorEconomics } from "@/lib/sponsor";
import {
  channelPostsPayload, FALLBACK_TEMPLATES, nextChannelPostsState, normalizeAnalytics,
  normalizeChannelPosts, normalizeShareKit, resolveTemplates, shareImageFileName,
  shareImageLines, templateFormPrefill, templateQuote, templateWithinCap,
  ticketsPerDayBarPcts, type CampaignAnalytics, type CampaignTemplate,
  type ChannelPostsState, type ShareImageModel, type ShareKit, type TemplateFormPrefill,
} from "@/lib/sponsorPolish";
import { haptic } from "@/lib/telegram";
import { wrapCanvasText } from "./ShareCard";

type SponsorStrings = Strings["sponsor"];
const muted: CSSProperties = { fontSize: 12.5, color: "var(--text-2)", margin: 0, lineHeight: 1.55 };
const panel: CSSProperties = { display: "flex", flexDirection: "column", gap: 10 };
const row: CSSProperties = { display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 12, fontSize: 13 };
const ghostBtn: CSSProperties = { display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13 };

/** Same pattern as SponsorHub's CopyButton (not imported: that would cycle). */
function CopyButton({ text, label, copiedLabel }: { text: string; label: string; copiedLabel: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button type="button" className="btn-ghost" style={ghostBtn} onClick={async () => {
      try {
        await navigator.clipboard.writeText(text);
        haptic("success"); setCopied(true); setTimeout(() => setCopied(false), 1600);
      } catch { /* Clipboard blocked: text stays visible/selectable by hand. */ }
    }}>
      {copied ? <IconCheck size={15} aria-hidden="true" /> : <IconCopy size={15} aria-hidden="true" />}{" "}
      <span aria-live="polite">{copied ? copiedLabel : label}</span>
    </button>
  );
}

// ---- Campaign templates -------------------------------------------------------

const TEMPLATE_NAME_KEYS: Record<string, keyof SponsorStrings> = {
  templateWeekend: "templateWeekend", templateStarter: "templateStarter",
  templateGrowth: "templateGrowth", templateHeadline: "templateHeadline",
};

export function TemplatePicker({ t, capUsd, limits, prizeUsd, durationDays, onPick }: {
  t: SponsorStrings; capUsd: number; limits: SponsorEconomics;
  prizeUsd: number; durationDays: number; onPick: (prefill: TemplateFormPrefill) => void;
}) {
  const { language } = useLanguage();
  const digits = LANGUAGES[language].digits;
  // Fallback presets render instantly; server templates replace them when
  // the endpoint answers, and a missing endpoint changes nothing.
  const [templates, setTemplates] = useState<CampaignTemplate[]>(FALLBACK_TEMPLATES);
  useEffect(() => {
    let cancelled = false;
    apiFetch("/api/sponsor/campaign-templates").then(async (res) => {
      if (res.ok && !cancelled) setTemplates(resolveTemplates(await res.json().catch(() => null)));
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, []);
  return (
    <div style={panel}>
      <SectionHeader>{t.templatesTitle}</SectionHeader>
      <p style={muted}>{t.templatesHint}</p>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }} role="group" aria-label={t.templatesTitle}>
        {templates.map((template) => {
          const quote = templateQuote(template, limits);
          const withinCap = templateWithinCap(template, capUsd);
          const active = template.prizeValueUsd === prizeUsd && template.durationDays === durationDays;
          const nameKey = template.nameKey ? TEMPLATE_NAME_KEYS[template.nameKey] : undefined;
          // One text node per summary: numbers stay glued to their words
          // (bidi-safe under RTL, digits localized as a whole phrase).
          const summary = digits(`$${template.prizeValueUsd} · ${template.durationDays} ${t.daysWord} · `
            + `${quote.ticketCount} ${t.quoteTickets} · ${t.quoteThreshold} ${quote.threshold}`);
          return (
            <button key={template.id} type="button" className="chip" data-active={active}
              aria-pressed={active} disabled={!withinCap} title={withinCap ? undefined : t.templateOverCap}
              style={{ height: "auto", padding: "8px 13px", textAlign: "start", opacity: withinCap ? 1 : 0.55 }}
              onClick={() => { haptic("select"); onPick(templateFormPrefill(template)); }}>
              <span style={{ display: "block", fontWeight: 700 }}>{nameKey ? (t[nameKey] as string) : t.templateGeneric}</span>
              <span style={{ display: "block", fontSize: 11.5, fontWeight: 500 }}>{summary}</span>
              {!withinCap && <span style={{ display: "block", fontSize: 11 }}>{t.templateOverCap}</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}

// ---- Share kit panel (post text + share image) --------------------------------

async function renderShareImagePng(model: ShareImageModel, lang: Language,
  labels: { prize: string; ticketPrice: string; ends: string }): Promise<Blob | null> {
  const width = 1200, height = 630;
  const canvas = document.createElement("canvas");
  canvas.width = width; canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const lines = shareImageLines(model, lang);
  ctx.fillStyle = "#17142b"; ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = "#A855F7"; ctx.fillRect(0, 0, width, 14);
  const x = 72, maxWidth = width - x * 2;
  ctx.textAlign = "left";
  let y = 110;
  if (lines.channelText) {
    ctx.fillStyle = "#b8b3d9"; ctx.font = "600 40px system-ui, sans-serif";
    ctx.fillText(lines.channelText, x, y); y += 84;
  }
  ctx.fillStyle = "#ffffff"; ctx.font = "700 64px system-ui, sans-serif";
  for (const line of wrapCanvasText((s) => ctx.measureText(s).width, lines.title, maxWidth, 2)) {
    ctx.fillText(line, x, y); y += 76;
  }
  y += 24;
  if (lines.prizeText) {
    ctx.fillStyle = "#f5c542"; ctx.font = "800 84px system-ui, sans-serif";
    ctx.fillText(`${labels.prize}: ${lines.prizeText}`, x, y); y += 92;
  }
  ctx.fillStyle = "#b8b3d9"; ctx.font = "500 42px system-ui, sans-serif";
  ctx.fillText(`${labels.ticketPrice}: ${lines.ticketText}`, x, y);
  if (lines.endsText) ctx.fillText(`${labels.ends}: ${lines.endsText}`, x, y + 58);
  return new Promise((resolve) => {
    try { canvas.toBlob((blob) => resolve(blob), "image/png"); }
    catch { resolve(null); } // tainted canvas
  });
}

export function ShareKitPanel({ t, campaign, channelName }: {
  t: SponsorStrings; campaign: SponsorCampaign; channelName?: string;
}) {
  const { language } = useLanguage();
  // Local kit first (deep link + post texts + image model from the campaign
  // itself); the endpoint only enriches it when it answers.
  const [kit, setKit] = useState<ShareKit>(() => normalizeShareKit(null, campaign, channelName));
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [imageFailed, setImageFailed] = useState(false);
  useEffect(() => {
    let cancelled = false;
    apiFetch(`/api/sponsor/campaigns/${encodeURIComponent(campaign.id)}/share-kit`).then(async (res) => {
      if (res.ok && !cancelled) {
        setKit(normalizeShareKit(await res.json().catch(() => null), campaign, channelName));
      }
    }).catch(() => undefined);
    return () => { cancelled = true; };
    // Campaign identity only: refetching on every hub reload is wasteful.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [campaign.id]);
  const labels = useMemo(() => ({ prize: t.prizeWord, ticketPrice: t.quoteTicketPrice, ends: t.shareEndsWord }), [t]);
  useEffect(() => {
    let cancelled = false;
    let url: string | null = null;
    renderShareImagePng(kit.shareImage, language, labels).then((blob) => {
      if (cancelled) return;
      if (!blob) { setImageFailed(true); return; }
      setImageFailed(false);
      url = URL.createObjectURL(blob);
      setPreviewUrl(url);
    }).catch(() => { if (!cancelled) setImageFailed(true); });
    return () => { cancelled = true; if (url) URL.revokeObjectURL(url); };
  }, [kit, language, labels]);

  async function shareOrDownload(mode: "share" | "download") {
    haptic("tap");
    const blob = await renderShareImagePng(kit.shareImage, language, labels).catch(() => null);
    if (!blob) { setImageFailed(true); return; }
    const file = new File([blob], shareImageFileName(kit.shareImage.title), { type: "image/png" });
    const nav = navigator as Navigator & { canShare?: (data: { files: File[] }) => boolean };
    if (mode === "share" && nav.canShare?.({ files: [file] }) && navigator.share) {
      try {
        await navigator.share({ title: kit.shareImage.title, text: kit.postText[language], files: [file] });
      } catch { /* share sheet dismissed; do not fall through to a download */ }
      return;
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = file.name; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <div style={panel}>
      {kit.fromServer && (
        <>
          <SectionHeader>{t.shareReadyPost}</SectionHeader>
          {LANGUAGE_LIST.map((l) => (
            <div key={l.code} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <p dir={l.dir} style={{ margin: 0, background: "var(--surface-1)", border: "1px solid var(--hairline)",
                borderRadius: "var(--radius-sm)", padding: "10px 12px", fontSize: 13, lineHeight: 1.55,
                color: "var(--text-1)", whiteSpace: "pre-wrap", textAlign: "start" }}>
                {kit.postText[l.code]}
              </p>
              <div><CopyButton text={kit.postText[l.code]} label={t.copyPost[l.code]} copiedLabel={t.copied} /></div>
            </div>
          ))}
        </>
      )}
      <SectionHeader>{t.shareImageTitle}</SectionHeader>
      {previewUrl && (
        <img src={previewUrl} alt={t.shareImageTitle}
          style={{ width: "100%", aspectRatio: "1200 / 630", borderRadius: "var(--radius-sm)", display: "block" }} />
      )}
      {imageFailed && <p role="status" style={muted}>{t.shareImageFailed}</p>}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <button type="button" className="btn-ghost" style={ghostBtn} onClick={() => void shareOrDownload("download")}>
          <IconPhoto size={15} aria-hidden="true" /> {t.shareImageDownload}
        </button>
        <button type="button" className="btn-ghost" style={ghostBtn} onClick={() => void shareOrDownload("share")}>
          <IconShare size={15} aria-hidden="true" /> {t.shareImageShare}
        </button>
      </div>
    </div>
  );
}

// ---- Sponsor analytics ----------------------------------------------------------

export function AnalyticsPanel({ t, campaignId }: { t: SponsorStrings; campaignId: string }) {
  const [analytics, setAnalytics] = useState<CampaignAnalytics | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "unavailable">("loading");
  useEffect(() => {
    let cancelled = false;
    apiFetch(`/api/sponsor/campaigns/${encodeURIComponent(campaignId)}/analytics`).then(async (res) => {
      if (cancelled) return;
      const parsed = res.ok ? normalizeAnalytics(await res.json().catch(() => null)) : null;
      setAnalytics(parsed);
      setState(parsed ? "ready" : "unavailable");
    }).catch(() => { if (!cancelled) setState("unavailable"); });
    return () => { cancelled = true; };
  }, [campaignId]);
  const usd = (n: number) => <Num>{n < 0 ? "-$" : "$"}{Math.abs(n).toFixed(2)}</Num>;
  const label = (text: string) => <span style={{ color: "var(--text-2)" }}>{text}</span>;
  const bars = analytics ? ticketsPerDayBarPcts(analytics.ticketsPerDay) : [];
  return (
    <div style={panel}>
      <SectionHeader>{t.analyticsTitle}</SectionHeader>
      {state === "loading" && <p style={muted}>{t.analyticsLoading}</p>}
      {state === "unavailable" && <p style={muted}>{t.analyticsUnavailable}</p>}
      {state === "ready" && analytics && (
        <>
          {analytics.views != null && <div style={row}>{label(t.analyticsViews)}<Num>{analytics.views}</Num></div>}
          {analytics.ticketsSold != null && <div style={row}>{label(t.analyticsTickets)}<Num>{analytics.ticketsSold}</Num></div>}
          {analytics.conversionPct != null && (
            <div style={row}>{label(t.analyticsConversion)}<Num>{analytics.conversionPct.toFixed(1)}%</Num></div>
          )}
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <span style={{ fontSize: 12.5, color: "var(--text-2)" }}>
              {t.analyticsPerDay}
              {analytics.avgTicketsPerDay != null && <>{" · "}{t.analyticsAvgPerDay} <Num>{analytics.avgTicketsPerDay.toFixed(1)}</Num></>}
            </span>
            {analytics.ticketsPerDay.length === 0 ? <p style={muted}>{t.analyticsNoDaily}</p> : (
              <div role="img" style={{ display: "flex", alignItems: "flex-end", gap: 3, height: 56 }}
                aria-label={`${t.analyticsPerDay}: ${analytics.ticketsPerDay.map((d) => `${d.date} ${d.tickets}`).join(", ")}`}>
                {analytics.ticketsPerDay.map((day, i) => (
                  <div key={day.date} title={`${day.date}: ${day.tickets}`}
                    style={{ flex: 1, minWidth: 3, height: `${Math.max(4, bars[i] ?? 0)}%`,
                      background: "var(--gradient-gold)", borderRadius: 3 }} />
                ))}
              </div>
            )}
          </div>
          {analytics.earningsHidden ? (
            <p role="status" style={muted}>{t.analyticsEarningsHidden}</p>
          ) : (
            <>
              {analytics.revenueUsd != null && <div style={row}>{label(t.revenueWord)}{usd(analytics.revenueUsd)}</div>}
              {analytics.thresholdProgressPct != null && (
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  <div style={row}>{label(t.quoteThreshold)}<Num>{Math.round(analytics.thresholdProgressPct)}%</Num></div>
                  <div className="progress-track" role="progressbar" aria-label={t.quoteThreshold}
                    aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(analytics.thresholdProgressPct)}>
                    <div className="progress-fill" style={{ width: `${analytics.thresholdProgressPct}%` }} />
                  </div>
                </div>
              )}
              {analytics.revenueVsThresholdUsd != null && (
                <div style={row}>{label(t.analyticsVsThreshold)}{usd(analytics.revenueVsThresholdUsd)}</div>
              )}
              {analytics.projectedReimbursementUsd != null && (
                <div style={row}>{label(t.analyticsProjectedReimbursement)}{usd(analytics.projectedReimbursementUsd)}</div>
              )}
              {analytics.projectedSponsorShareUsd != null && (
                <div style={row}>{label(t.analyticsProjectedShare)}{usd(analytics.projectedSponsorShareUsd)}</div>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}

// ---- Channel posts opt-in -------------------------------------------------------

export function ChannelPostsToggle({ t, campaignId }: { t: SponsorStrings; campaignId: string }) {
  const { language } = useLanguage();
  const [state, setState] = useState<ChannelPostsState | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let cancelled = false;
    apiFetch(`/api/sponsor/campaigns/${encodeURIComponent(campaignId)}/channel-posts`).then(async (res) => {
      if (cancelled) return;
      if (!res.ok) { setUnavailable(true); return; }
      setState(normalizeChannelPosts(await res.json().catch(() => null), language));
    }).catch(() => { if (!cancelled) setUnavailable(true); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [campaignId]);

  async function save(patch: Partial<Pick<ChannelPostsState, "optIn" | "language">>) {
    if (!state || saving) return;
    const previous = state;
    const next = nextChannelPostsState(state, patch);
    if (next.optIn === previous.optIn && next.language === previous.language) return;
    setState(next); // optimistic; rolled back below on any failure
    setSaving(true); setFailed(false);
    try {
      const res = await apiFetch(`/api/sponsor/campaigns/${encodeURIComponent(campaignId)}/channel-posts`,
        { method: "PUT", body: channelPostsPayload(next) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setState(normalizeChannelPosts(await res.json().catch(() => null), next.language));
      haptic("success");
    } catch {
      setState(previous); setFailed(true); haptic("warning");
    } finally { setSaving(false); }
  }

  const canTurnOn = Boolean(state?.botAdminVerified);
  return (
    <div style={panel}>
      <SectionHeader>{t.channelPostsTitle}</SectionHeader>
      <p style={muted}>{t.channelPostsBody}</p>
      {unavailable ? <p role="status" style={muted}>{t.channelPostsUnavailable}</p>
        : !state ? <p style={muted}>{t.analyticsLoading}</p> : (
        <>
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <button type="button" role="switch" aria-checked={state.optIn} aria-label={t.channelPostsTitle}
              disabled={saving || (!state.optIn && !canTurnOn)}
              onClick={() => void save({ optIn: !state.optIn })}
              style={{ width: 52, height: 30, borderRadius: 100, border: "1px solid var(--hairline)",
                background: state.optIn ? "var(--gradient-gold)" : "var(--surface-1)", position: "relative",
                cursor: "pointer", flexShrink: 0, opacity: !state.optIn && !canTurnOn ? 0.55 : 1 }}>
              <span aria-hidden="true" style={{ position: "absolute", top: 3,
                insetInlineStart: state.optIn ? 25 : 3, width: 22, height: 22, borderRadius: "50%",
                background: "#ffffff", transition: "inset-inline-start 0.15s ease" }} />
            </button>
            <span style={{ fontSize: 13, fontWeight: 600, color: "var(--text-1)" }} aria-live="polite">
              {state.optIn ? t.channelPostsOn : t.channelPostsOff}
            </span>
            <span style={{ fontSize: 12.5, color: "var(--text-2)" }}>{t.channelPostsLanguage}</span>
            <div role="group" aria-label={t.channelPostsLanguage} style={{ display: "flex", gap: 6 }}>
              {LANGUAGE_LIST.map((l) => (
                <button key={l.code} type="button" className="chip" data-active={state.language === l.code}
                  aria-pressed={state.language === l.code} disabled={saving}
                  onClick={() => void save({ language: l.code })}>{l.nativeName}</button>
              ))}
            </div>
          </div>
          {!canTurnOn && <p role="status" style={muted}>{t.channelPostsBotAdmin}</p>}
          {failed && <p role="alert" style={{ ...muted, color: "var(--coral-text)" }}>{t.channelPostsFailed}</p>}
        </>
      )}
    </div>
  );
}
