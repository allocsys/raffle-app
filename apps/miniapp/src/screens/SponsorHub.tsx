// Raffle Hub P2 -- "For channels" sponsor hub (lazy-loaded from App).
// Apply + channel verification, campaign request form with live quote,
// my-campaigns dashboard, escrow deposit (wallet/manual), and share kit.
// Backend contracts land in parallel (P1): every payload goes through the
// defensive normalizers in lib/sponsor.ts and 404/absent endpoints degrade
// to honest empty/unavailable states instead of blanking the screen.
import { mediaUrl } from "@/lib/apiBase";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import {
  IconAlertTriangle,
  IconCheck,
  IconCopy,
  IconExternalLink,
  IconLock,
  IconRefresh,
  IconShare,
  IconShieldCheck,
  IconSpeakerphone,
} from "@tabler/icons-react";
import { AmountSlider } from "@/components/AmountSlider";
import { EmptyState, ErrorState, SectionHeader } from "@/components/ui";
import { apiFetch, newIdempotencyKey } from "@/lib/api";
import { useLanguage, Countdown, Ltr, Num, type Strings, LANGUAGE_LIST, type Language } from "@/lib/i18n";
import { formatGrouped } from "@/lib/wallet";
import {
  campaignSalesProgress,
  canPayEscrowFromWallet,
  campaignDeepLink,
  channelPostText,
  channelPostVariants,
  channelUrl,
  normalizeCampaign,
  normalizeEconomics,
  DEFAULT_ECONOMICS,
  type SponsorEconomics,
  normalizeCampaigns,
  normalizeSponsor,
  parseChannelUsername,
  projectedShareUsd,
  quoteCampaign,
  sponsorEarningsSummary,
  sponsorPrizeCapUsd,
  validateCampaignForm,
  validateManualEscrow,
  type CampaignFormError,
  type CampaignStatus,
  type ShareVariantKind,
  type Sponsor,
  type SponsorCampaign,
  type SponsorQuote,
} from "@/lib/sponsor";
import { haptic } from "@/lib/telegram";
import { useNow } from "@/lib/ticker";
import { AnalyticsPanel, ChannelPostsToggle, ShareKitPanel, TemplatePicker } from "./SponsorPolish";

type SponsorStrings = Strings["sponsor"];

// Module cache (Wallet pattern): revisiting the hub renders instantly from
// the last load instead of flashing skeletons / shifting layout.
let hubCache: { sponsor: Sponsor | null; campaigns: SponsorCampaign[] } | null = null;

/** Statuses a campaign can only reach after admin approval. */
const APPROVED_STATUSES: CampaignStatus[] = [
  "awaiting_escrow",
  "live",
  "paused",
  "completed",
  "refunded",
  "cancelled",
  "expired",
];

export function SponsorHub({ onBack }: { onBack?: () => void }) {
  const { strings, dir } = useLanguage();
  const t = strings.sponsor;
  const [sponsor, setSponsor] = useState<Sponsor | null>(hubCache?.sponsor ?? null);
  const [campaigns, setCampaigns] = useState<SponsorCampaign[]>(hubCache?.campaigns ?? []);
  const [loading, setLoading] = useState(!hubCache);
  const [loadError, setLoadError] = useState(false);
  const [campaignsError, setCampaignsError] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [balanceUsd, setBalanceUsd] = useState<number | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [economics, setEconomics] = useState<SponsorEconomics | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    if (!hubCache) setLoading(true);
    setLoadError(false);
    try {
      const res = await apiFetch("/api/sponsor/me");
      // 404/501: either no sponsor record yet or the sponsor API is not
      // deployed -- either way the apply flow is the right surface; a 404
      // on apply itself flips the unavailable banner on.
      if (res.status === 404 || res.status === 501) {
        if (mountedRef.current) {
          setSponsor(null);
          setCampaigns([]);
          hubCache = { sponsor: null, campaigns: [] };
        }
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const payload = await res.json().catch(() => null);
      const me = normalizeSponsor(payload);
      if (mountedRef.current) setEconomics(normalizeEconomics(payload));
      let list: SponsorCampaign[] = hubCache?.campaigns ?? [];
      let listError = false;
      if (me) {
        try {
          const campaignsRes = await apiFetch("/api/sponsor/campaigns");
          if (campaignsRes.ok) {
            list = normalizeCampaigns(await campaignsRes.json().catch(() => null));
          } else if (campaignsRes.status === 404 || campaignsRes.status === 501) {
            list = [];
          } else {
            // Keep the sponsor surface (and any cached campaigns) instead of
            // blanking the whole hub for a campaigns-list failure.
            listError = true;
          }
        } catch {
          listError = true;
        }
      } else {
        list = [];
      }
      if (mountedRef.current) {
        setSponsor(me);
        setCampaigns(list);
        setCampaignsError(listError);
        if (!listError) hubCache = { sponsor: me, campaigns: list };
      }
    } catch {
      if (mountedRef.current && !hubCache) setLoadError(true);
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, reloadKey]);

  // The earnings dashboard opens once any campaign request has been approved.
  const dashboardUnlocked = campaigns.some((c) => APPROVED_STATUSES.includes(c.status));
  const needsBalance = campaigns.some((c) => c.status === "awaiting_escrow");
  useEffect(() => {
    if (!needsBalance) return;
    let cancelled = false;
    apiFetch("/api/wallet")
      .then(async (res) => {
        if (!res.ok) return;
        const data = (await res.json().catch(() => null)) as { balanceUsd?: unknown } | null;
        if (!cancelled && typeof data?.balanceUsd === "number") setBalanceUsd(data.balanceUsd);
      })
      .catch(() => {
        // Balance unknown: wallet escrow stays disabled, manual still works.
      });
    return () => {
      cancelled = true;
    };
  }, [needsBalance, reloadKey]);

  const capUsd = useMemo(
    () => economics?.capUsd ?? sponsorPrizeCapUsd(sponsor, campaigns),
    [economics, sponsor, campaigns],
  );
  const limits = economics ?? { ...DEFAULT_ECONOMICS, capUsd };

  function handleApplied(next: Sponsor | null) {
    if (next) {
      // Trust the apply response: an immediate refetch could race backend
      // consistency and bounce the user back to the apply form.
      setSponsor(next);
      hubCache = { sponsor: next, campaigns: hubCache?.campaigns ?? [] };
    } else {
      setReloadKey((k) => k + 1);
    }
  }

  function handleCampaignCreated(created: SponsorCampaign | null) {
    if (created?.id) {
      setCampaigns((prev) => {
        const next = [created, ...prev.filter((c) => c.id !== created.id)];
        if (hubCache) hubCache.campaigns = next;
        return next;
      });
    } else {
      setReloadKey((k) => k + 1);
    }
  }

  return (
    <div className="screen-enter" style={{ display: "flex", flexDirection: "column", gap: 18, paddingTop: 16, paddingBottom: 8 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
        <button
          onClick={() => {
            haptic("tap");
            onBack?.();
          }}
          style={{ background: "none", border: "none", color: "var(--text-2)", fontSize: 13, cursor: "pointer", padding: "0 8px", marginInlineStart: -8, minHeight: 44, minWidth: 44, textAlign: "start" }}
        >
          {dir === "rtl" ? "→" : "←"} {t.back}
        </button>
        <button
          className="btn-ghost"
          onClick={() => {
            haptic("tap");
            setReloadKey((k) => k + 1);
          }}
          style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13 }}
        >
          <IconRefresh size={15} /> {t.refresh}
        </button>
      </div>

      <h2 style={{ fontFamily: "var(--font-heading)", fontSize: 22, fontWeight: 800, color: "var(--text-1)", margin: 0 }}>
        {t.title}
      </h2>

      {unavailable && (
        <p role="status" style={{ ...cardStyle, margin: 0, fontSize: 13, color: "var(--text-2)", lineHeight: 1.5 }}>
          {t.unavailable}
        </p>
      )}

      {loading ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }} role="status" aria-label={t.loading}>
          <div className="skeleton" style={{ height: 132, borderRadius: "var(--radius-card)" }} />
          <div className="skeleton" style={{ height: 116, borderRadius: "var(--radius-card)" }} />
          <div className="skeleton" style={{ height: 180, borderRadius: "var(--radius-card)" }} />
        </div>
      ) : loadError ? (
        <ErrorState message={t.loadError} onRetry={() => setReloadKey((k) => k + 1)} />
      ) : !sponsor ? (
        <>
          <IntroCard t={t} />
          <VerificationBox t={t} />
          <ApplyForm t={t} onApplied={handleApplied} onUnavailable={() => setUnavailable(true)} />
        </>
      ) : (
        <>
          <SponsorHeader t={t} sponsor={sponsor} />
          {sponsor.status === "pending" || sponsor.status === "unknown" ? (
            <p style={mutedStyle}>{t.pendingBody}</p>
          ) : null}
          {sponsor.status === "rejected" && (
            <>
              <p style={mutedStyle}>{t.rejectedBody}</p>
              <VerificationBox t={t} />
              <ApplyForm
                t={t}
                initialUsername={sponsor.channelUsername ?? ""}
                cta={t.reapplyCta}
                onApplied={handleApplied}
                onUnavailable={() => setUnavailable(true)}
              />
            </>
          )}
          {sponsor.status === "banned" && <p style={mutedStyle}>{t.bannedBody}</p>}
          {sponsor.status === "approved" && <p style={mutedStyle}>{t.stepsNote}</p>}
          {sponsor.status === "approved" && (
            <CampaignForm
              t={t}
              limits={limits}
              capUsd={capUsd}
              onCreated={handleCampaignCreated}
              onUnavailable={() => setUnavailable(true)}
            />
          )}
          {(sponsor.status === "approved" || sponsor.status === "banned" || campaigns.length > 0) && (
            <section style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              {dashboardUnlocked ? (
                <EarningsSummary t={t} sponsor={sponsor} campaigns={campaigns} />
              ) : campaigns.length > 0 ? (
                <p style={mutedStyle}>{t.dashboardLocked}</p>
              ) : null}
              <SectionHeader>{t.myCampaigns}</SectionHeader>
              {campaignsError && campaigns.length === 0 ? (
                <ErrorState message={t.campaignsLoadError} onRetry={() => setReloadKey((k) => k + 1)} />
              ) : campaigns.length === 0 ? (
                <EmptyState
                  icon={<IconSpeakerphone size={30} stroke={1.5} color="var(--gold-text)" aria-hidden="true" />}
                  headline={t.noCampaigns}
                  body={t.noCampaignsBody}
                />
              ) : (
                campaigns.map((campaign) => (
                  <CampaignCard
                    key={campaign.id || campaign.title}
                    t={t}
                    campaign={campaign}
                    balanceUsd={balanceUsd}
                    limits={limits}
                    capUsd={capUsd}
                    canAct={sponsor.status === "approved"}
                    channelName={sponsor.channelTitle ?? sponsor.channelUsername}
                    onSaved={handleCampaignCreated}
                    onEscrowDone={() => setReloadKey((k) => k + 1)}
                    onUnavailable={() => setUnavailable(true)}
                  />
                ))
              )}
            </section>
          )}
        </>
      )}
    </div>
  );
}

// ---- Pieces -----------------------------------------------------------------

const cardStyle: CSSProperties = {
  background: "var(--card)",
  border: "1px solid var(--hairline)",
  borderRadius: "var(--radius-card)",
  padding: 16,
  boxShadow: "var(--shadow-card)",
};
const inputStyle: CSSProperties = {
  background: "var(--surface-1)",
  border: "1px solid var(--border)",
  borderRadius: "var(--radius-sm)",
  padding: "11px 13px",
  minHeight: 48,
  fontSize: 15,
  color: "var(--text-1)",
  width: "100%",
};
const labelStyle: CSSProperties = { fontSize: 12, color: "var(--text-secondary)", fontWeight: 600 };
const mutedStyle: CSSProperties = { fontSize: 13, color: "var(--text-2)", margin: 0, lineHeight: 1.55 };
const errorStyle: CSSProperties = { fontSize: 12, color: "var(--coral-text)", margin: 0, lineHeight: 1.45 };

function Field({
  id,
  label,
  error,
  children,
}: {
  id: string;
  label: string;
  error?: string;
  children: ReactNode;
}) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <label htmlFor={id} style={labelStyle}>
        {label}
      </label>
      {children}
      {error && (
        <p role="alert" style={errorStyle}>
          {error}
        </p>
      )}
    </div>
  );
}

function CopyButton({ text, label, copiedLabel }: { text: string; label: string; copiedLabel: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="btn-ghost"
      style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13 }}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          haptic("success");
          setCopied(true);
          setTimeout(() => setCopied(false), 1600);
        } catch {
          // Clipboard blocked: the text stays visible/selectable by hand.
        }
      }}
    >
      {copied ? <IconCheck size={15} aria-hidden="true" /> : <IconCopy size={15} aria-hidden="true" />}{" "}
      <span aria-live="polite">{copied ? copiedLabel : label}</span>
    </button>
  );
}

function IntroCard({ t }: { t: SponsorStrings }) {
  return (
    <div style={{ ...cardStyle, background: "var(--gradient-hero)", display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <span
          aria-hidden="true"
          style={{
            width: 40,
            height: 40,
            borderRadius: "50%",
            background: "var(--gradient-gold)",
            color: "#3D2C05",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            flexShrink: 0,
          }}
        >
          <IconSpeakerphone size={20} stroke={1.75} />
        </span>
        <h3 style={{ fontFamily: "var(--font-heading)", fontSize: 17, fontWeight: 700, color: "var(--text-1)", margin: 0 }}>
          {t.introTitle}
        </h3>
      </div>
      <p style={mutedStyle}>{t.introBody}</p>
      {[t.introEscrow, t.introShare, t.introRefund].map((line) => (
        <p key={line} style={{ ...mutedStyle, display: "flex", gap: 8 }}>
          <IconShieldCheck size={16} stroke={1.75} color="var(--teal-text)" style={{ flexShrink: 0, marginTop: 2 }} />
          <span>{line}</span>
        </p>
      ))}
    </div>
  );
}

function VerificationBox({ t }: { t: SponsorStrings }) {
  return (
    <div style={{ ...cardStyle, display: "flex", flexDirection: "column", gap: 10 }}>
      <SectionHeader>{t.verifyTitle}</SectionHeader>
      <p style={mutedStyle}>{t.verifyAdmin}</p>
    </div>
  );
}

async function errorMessage(res: Response, t: SponsorStrings, fallback: string): Promise<string> {
  if (res.status === 429) return t.errRateLimit;
  const body = (await res.json().catch(() => null)) as { error?: string } | null;
  const known: Record<string, string> = {
    channel_already_claimed: t.errClaimed,
    sponsor_already_applied: t.errOtherChannel,
    sponsor_reverify_required: t.errReverify,
    sponsor_prize_cap_exceeded: t.errPrizeCap,
    sponsor_banned: t.bannedBody,
    account_suspended: t.bannedBody,
    campaign_locked: t.errLocked,
    invalid_campaign_status: t.errLocked,
  };
  return (body?.error && known[body.error]) || fallback;
}

function ApplyForm({
  t,
  initialUsername = "",
  cta,
  onApplied,
  onUnavailable,
}: {
  t: SponsorStrings;
  initialUsername?: string;
  cta?: string;
  onApplied: (sponsor: Sponsor | null) => void;
  onUnavailable: () => void;
}) {
  const [username, setUsername] = useState(initialUsername);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  // Set to the channel another account holds, to offer moving it here.
  const [claimedChannel, setClaimedChannel] = useState<string | null>(null);
  const [confirmMove, setConfirmMove] = useState(false);
  const [moveRequested, setMoveRequested] = useState(false);

  async function moveChannel() {
    if (!claimedChannel) return;
    if (!confirmMove) {
      setConfirmMove(true);
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      const res = await apiFetch("/api/sponsor/claim-channel", {
        method: "POST",
        body: { channel: claimedChannel },
      });
      if (!res.ok) {
        const body = (await res.clone().json().catch(() => null)) as { error?: string } | null;
        const known: Record<string, string> = {
          channel_proof_required: t.channelProofRequired,
          channel_not_owner: t.moveNotOwner,
          channel_move_blocked: t.moveBlocked,
        };
        haptic("warning");
        setError((body?.error && known[body.error]) || (await errorMessage(res, t, t.moveFailed)));
        return;
      }
      haptic("success");
      setMoveRequested(true);
    } catch {
      setError(t.moveFailed);
    } finally {
      setConfirmMove(false);
      setSubmitting(false);
    }
  }

  async function submit() {
    const parsed = parseChannelUsername(username);
    if (!parsed) {
      setError(t.channelInvalid);
      haptic("warning");
      return;
    }
    setError(null);
    setClaimedChannel(null);
    setConfirmMove(false);
    setMoveRequested(false);
    setSubmitting(true);
    try {
      const res = await apiFetch("/api/sponsor/apply", {
        method: "POST",
        body: { channel: parsed },
      });
      if (res.status === 404 || res.status === 501) {
        onUnavailable();
        return;
      }
      if (res.status === 403) {
        const body = (await res.clone().json().catch(() => null)) as { error?: string } | null;
        if (body?.error === "channel_proof_required") {
          haptic("warning");
          setError(t.channelProofRequired);
          return;
        }
      }
      if (!res.ok) {
        const body = (await res.clone().json().catch(() => null)) as { error?: string } | null;
        if (body?.error === "channel_already_claimed") setClaimedChannel(parsed);
        setError(await errorMessage(res, t, t.applyFailed));
        return;
      }
      haptic("success");
      setSubmitted(true);
      onApplied(normalizeSponsor(await res.json().catch(() => null)));
    } catch {
      setError(t.applyFailed);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form
      style={{ ...cardStyle, display: "flex", flexDirection: "column", gap: 12 }}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <Field id="sponsor-channel" label={t.channelLabel} error={error ?? undefined}>
        <input
          id="sponsor-channel"
          dir="ltr"
          autoCapitalize="none"
          autoCorrect="off"
          value={username}
          aria-invalid={error != null}
          placeholder={t.channelPlaceholder}
          onChange={(e) => setUsername(e.target.value)}
          style={inputStyle}
        />
      </Field>
      {submitted && (
        <p role="status" style={{ fontSize: 13, color: "var(--teal-text)", margin: 0, fontWeight: 600 }}>
          {t.applySubmitted}
        </p>
      )}
      <button type="submit" className="btn-gold" disabled={submitting} style={{ width: "100%", fontSize: 15 }}>
        {submitting ? t.applying : (cta ?? t.applyCta)}
      </button>
      {moveRequested && (
        <p role="status" style={mutedStyle}>
          {t.moveRequested}
        </p>
      )}
      {claimedChannel && (
        <>
          <p style={mutedStyle}>{t.moveHint}</p>
          <button type="button" disabled={submitting} onClick={() => void moveChannel()} style={inputStyle}>
            {confirmMove ? t.tapToConfirm : t.moveCta}
          </button>
        </>
      )}
    </form>
  );
}

function sponsorStatusLabel(t: SponsorStrings, status: Sponsor["status"]): string {
  switch (status) {
    case "approved":
      return t.statusApproved;
    case "rejected":
      return t.statusRejected;
    case "banned":
      return t.statusBanned;
    case "pending":
      return t.statusPending;
    default:
      return t.statusUnknown;
  }
}

function Pill({ label, tone }: { label: string; tone: "gold" | "teal" | "coral" | "muted" | "violet" }) {
  const colors: Record<typeof tone, { bg: string; fg: string }> = {
    gold: { bg: "var(--bg-accent)", fg: "var(--gold-text)" },
    teal: { bg: "var(--bg-success)", fg: "var(--teal-text)" },
    coral: { bg: "rgba(255,107,74,0.14)", fg: "var(--coral-text)" },
    muted: { bg: "var(--surface-1)", fg: "var(--text-2)" },
    violet: { bg: "rgba(124,92,255,0.16)", fg: "var(--violet-text)" },
  };
  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 4,
        background: colors[tone].bg,
        color: colors[tone].fg,
        fontSize: 11,
        fontWeight: 700,
        padding: "4px 10px",
        borderRadius: 100,
        whiteSpace: "nowrap",
      }}
    >
      {label}
    </span>
  );
}

function ChannelAvatar({ sponsor, size = 48 }: { sponsor: Pick<Sponsor, "avatarUrl" | "channelTitle" | "channelUsername">; size?: number }) {
  const [failed, setFailed] = useState(false);
  const initial = (sponsor.channelTitle ?? sponsor.channelUsername ?? "?").charAt(0).toUpperCase();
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
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        fontFamily: "var(--font-heading)",
        fontWeight: 800,
        fontSize: size * 0.42,
        flexShrink: 0,
      }}
    >
      {initial}
    </span>
  );
}

function SponsorHeader({ t, sponsor }: { t: SponsorStrings; sponsor: Sponsor }) {
  const { language } = useLanguage();
  const url = channelUrl(sponsor.channelUsername);
  const tone = sponsor.status === "approved" ? "teal" : sponsor.status === "pending" ? "gold" : "coral";
  return (
    <div style={{ ...cardStyle, background: "var(--gradient-hero)", display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        <ChannelAvatar sponsor={sponsor} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontFamily: "var(--font-heading)", fontSize: 16, fontWeight: 700, color: "var(--text-1)" }}>
            {sponsor.channelTitle ?? sponsor.channelUsername ?? t.title}
          </div>
          {sponsor.channelUsername && (
            <div style={{ fontSize: 13, color: "var(--text-2)" }}>
              <Ltr>@{sponsor.channelUsername}</Ltr>
            </div>
          )}
        </div>
        <Pill label={sponsorStatusLabel(t, sponsor.status)} tone={tone} />
      </div>
      {(sponsor.subscriberCount != null || sponsor.campaignsRun != null || sponsor.prizesPaidUsd != null) && (
        <div style={{ display: "flex", gap: 16, flexWrap: "wrap", fontSize: 12, color: "var(--text-2)" }}>
          {sponsor.subscriberCount != null && (
            <span>
              <Num>{formatGrouped(sponsor.subscriberCount, language)}</Num> {t.subscribersWord}
            </span>
          )}
          {sponsor.campaignsRun != null && (
            <span>
              <Num>{sponsor.campaignsRun}</Num> {t.campaignsRunWord}
            </span>
          )}
          {sponsor.prizesPaidUsd != null && (
            <span>
              <Num>${sponsor.prizesPaidUsd.toFixed(2)}</Num> {t.prizesPaidWord}
            </span>
          )}
        </div>
      )}
      {sponsor.note && (
        <p style={mutedStyle}>
          <strong style={{ color: "var(--text-1)" }}>{t.noteLabel}:</strong> {sponsor.note}
        </p>
      )}
      {url && (
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13, fontWeight: 600, minHeight: 44 }}
        >
          {t.viewChannel} <IconExternalLink size={15} />
        </a>
      )}
    </div>
  );
}

// ---- Campaign request form + live quote -------------------------------------

function CampaignForm({
  t,
  capUsd,
  limits,
  initial,
  onClose,
  onCreated,
  onUnavailable,
}: {
  t: SponsorStrings;
  capUsd: number;
  limits: SponsorEconomics;
  /** Set to edit a pending_review campaign instead of creating one. */
  initial?: SponsorCampaign;
  onClose?: () => void;
  onCreated: (campaign: SponsorCampaign | null) => void;
  onUnavailable: () => void;
}) {
  const [open, setOpen] = useState(Boolean(initial));
  const [title, setTitle] = useState(initial?.title ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [prizeInput, setPrizeInput] = useState(String(initial?.prizeValueUsd ?? 100));
  const [durationDays, setDurationDays] = useState(initial?.durationDays ?? 7);
  const [category, setCategory] = useState(initial?.category ?? "");
  const [tagsRaw, setTagsRaw] = useState(initial?.tags.join(", ") ?? "");
  const [errors, setErrors] = useState<Set<CampaignFormError>>(new Set());
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  const prizeUsd = Number(prizeInput);
  const quote = useMemo(
    () => quoteCampaign(Number.isFinite(prizeUsd) ? prizeUsd : 0, limits.ticketPriceUsd, limits),
    [prizeUsd, limits],
  );

  const errorText: Record<CampaignFormError, string> = {
    title: t.errTitle,
    description: t.errDescription,
    prizeRange: t.errPrizeRange.replace("{min}", String(limits.minPrizeUsd)).replace("{max}", String(limits.maxPrizeUsd)),
    prizeCap: t.errPrizeCap,
    duration: t.errDuration.replace("{min}", String(limits.minDurationDays)).replace("{max}", String(limits.maxDurationDays)),
    category: t.errCategory,
    tags: t.errTags,
  };
  const fieldError = (...keys: CampaignFormError[]) => {
    const hit = keys.find((k) => errors.has(k));
    return hit ? errorText[hit] : undefined;
  };

  async function submit() {
    const result = validateCampaignForm(
      { title, description, prizeUsd, durationDays, category, tagsRaw },
      capUsd,
      limits,
    );
    if (!result.ok) {
      setErrors(new Set(result.errors));
      haptic("warning");
      return;
    }
    setErrors(new Set());
    setSubmitError(null);
    setSubmitted(false);
    setSubmitting(true);
    try {
      const url = initial ? `/api/sponsor/campaigns/${encodeURIComponent(initial.id)}` : "/api/sponsor/campaigns";
      const res = await apiFetch(url, {
        method: initial ? "PATCH" : "POST",
        body: {
          title: title.trim(),
          description: description.trim() || undefined,
          prizeValueUsd: prizeUsd,
          durationDays,
          category: category.trim() || undefined,
          tags: result.tags.length > 0 ? result.tags : undefined,
        },
      });
      if (res.status === 404 || res.status === 501) {
        onUnavailable();
        return;
      }
      if (!res.ok) {
        setSubmitError(await errorMessage(res, t, t.campaignFailed));
        return;
      }
      haptic("success");
      setSubmitted(true);
      onCreated(normalizeCampaign(await res.json().catch(() => null)));
      if (initial) {
        onClose?.();
        return;
      }
      setTitle("");
      setDescription("");
      setCategory("");
      setTagsRaw("");
    } catch {
      setSubmitError(t.campaignFailed);
    } finally {
      setSubmitting(false);
    }
  }

  if (!open) {
    return (
      <button
        type="button"
        className="btn-gold"
        style={{ width: "100%", fontSize: 15 }}
        onClick={() => {
          haptic("tap");
          setOpen(true);
        }}
      >
        {t.newCampaign}
      </button>
    );
  }

  return (
    <form
      style={{ ...cardStyle, display: "flex", flexDirection: "column", gap: 14 }}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <SectionHeader>{initial ? t.editCampaign : t.newCampaign}</SectionHeader>
      {!initial && (
        <TemplatePicker
          t={t}
          capUsd={capUsd}
          limits={limits}
          prizeUsd={prizeUsd}
          durationDays={durationDays}
          onPick={(prefill) => {
            // Prefill only: sponsor edits freely, submit validation unchanged.
            setPrizeInput(prefill.prizeInput);
            setDurationDays(prefill.durationDays);
            if (prefill.category != null) setCategory(prefill.category);
            if (prefill.tagsRaw != null) setTagsRaw(prefill.tagsRaw);
          }}
        />
      )}
      <Field id="campaign-title" label={t.formTitle} error={fieldError("title")}>
        <input id="campaign-title" value={title} maxLength={120} aria-invalid={errors.has("title")} onChange={(e) => setTitle(e.target.value)} style={inputStyle} />
      </Field>
      <Field id="campaign-description" label={`${t.formDescription} (${t.optionalWord})`} error={fieldError("description")}>
        <textarea
          id="campaign-description"
          value={description}
          rows={3}
          onChange={(e) => setDescription(e.target.value)}
          style={{ ...inputStyle, resize: "vertical" }}
        />
      </Field>
      <Field id="campaign-prize" label={t.formPrize} error={fieldError("prizeRange", "prizeCap")}>
        <input
          id="campaign-prize"
          type="number"
          inputMode="decimal"
          min={limits.minPrizeUsd}
          max={limits.maxPrizeUsd}
          step="1"
          value={prizeInput}
          aria-invalid={errors.has("prizeRange") || errors.has("prizeCap")}
          onChange={(e) => setPrizeInput(e.target.value)}
          style={inputStyle}
        />
        <AmountSlider
          value={prizeUsd}
          min={limits.minPrizeUsd}
          max={limits.maxPrizeUsd}
          step={5}
          log
          format={(n) => `$${n}`}
          ariaLabel={t.formPrize}
          onChange={(n) => setPrizeInput(String(n))}
        />
        {capUsd < limits.maxPrizeUsd && <span style={{ fontSize: 11, color: "var(--text-3)", lineHeight: 1.45 }}>{t.capNote.replace("{cap}", String(capUsd))}</span>}
      </Field>

      <Field id="campaign-duration" label={`${t.formDuration}: ${durationDays} ${t.daysWord}`} error={fieldError("duration")}>
        <AmountSlider
          value={durationDays}
          min={limits.minDurationDays}
          max={limits.maxDurationDays}
          step={1}
          format={(n) => `${n}`}
          ariaLabel={t.formDuration}
          onChange={setDurationDays}
        />
      </Field>

      <div style={{ display: "flex", gap: 10 }}>
        <div style={{ flex: 1 }}>
          <Field id="campaign-category" label={`${t.formCategory} (${t.optionalWord})`} error={fieldError("category")}>
            <input
              id="campaign-category"
              value={category}
              placeholder={t.formCategoryPlaceholder}
              onChange={(e) => setCategory(e.target.value)}
              style={inputStyle}
            />
          </Field>
        </div>
        <div style={{ flex: 1 }}>
          <Field id="campaign-tags" label={`${t.formTags} (${t.optionalWord})`} error={fieldError("tags")}>
            <input
              id="campaign-tags"
              value={tagsRaw}
              placeholder={t.formTagsPlaceholder}
              onChange={(e) => setTagsRaw(e.target.value)}
              style={inputStyle}
            />
          </Field>
        </div>
      </div>

      <QuotePanel t={t} quote={quote} />

      {submitError && (
        <p role="alert" style={errorStyle}>
          {submitError}
        </p>
      )}
      {submitted && (
        <p role="status" style={{ fontSize: 13, color: "var(--teal-text)", margin: 0, fontWeight: 600 }}>
          {t.campaignSubmitted}
        </p>
      )}
      <button type="submit" className="btn-gold" disabled={submitting} style={{ width: "100%", fontSize: 15 }}>
        {submitting ? t.submittingCampaign : initial ? t.saveChanges : t.submitCampaign}
      </button>
      {initial && (
        <button type="button" className="btn-ghost" onClick={onClose}>
          {t.keepCampaign}
        </button>
      )}
    </form>
  );
}

function QuoteRow({ label, children, strong }: { label: string; children: ReactNode; strong?: boolean }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 12, fontSize: 13 }}>
      <span style={{ color: "var(--text-2)" }}>{label}</span>
      <span style={{ color: "var(--text-1)", fontWeight: strong ? 700 : 500, textAlign: "end" }}>{children}</span>
    </div>
  );
}

function OutcomeBlock({
  title,
  body,
  children,
}: {
  title: string;
  body: string;
  children: ReactNode;
}) {
  return (
    <div
      style={{
        background: "var(--surface-1)",
        border: "1px solid var(--hairline)",
        borderRadius: "var(--radius-sm)",
        padding: "10px 12px",
        display: "flex",
        flexDirection: "column",
        gap: 6,
      }}
    >
      <div style={{ fontSize: 13, fontWeight: 700, color: "var(--text-1)" }}>{title}</div>
      <p style={{ ...mutedStyle, fontSize: 12 }}>{body}</p>
      {children}
    </div>
  );
}

function QuotePanel({ t, quote }: { t: SponsorStrings; quote: SponsorQuote }) {
  const usd = (n: number) => <Num>${n.toFixed(2)}</Num>;
  return (
    <div
      aria-live="polite"
      style={{
        background: "var(--gradient-hero)",
        border: "1px solid var(--hairline)",
        borderRadius: "var(--radius-card)",
        padding: 14,
        display: "flex",
        flexDirection: "column",
        gap: 12,
      }}
    >
      <SectionHeader>{t.quoteTitle}</SectionHeader>
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        <QuoteRow label={t.quoteTicketPrice}>{usd(quote.ticketPriceUsd)}</QuoteRow>
        <QuoteRow label={t.quoteTickets}>
          <Num>{quote.ticketCount}</Num>
        </QuoteRow>
        <QuoteRow label={t.quoteThreshold}>
          <Num>{quote.threshold}</Num>
        </QuoteRow>
        <QuoteRow label={t.quoteEscrowDue} strong>
          {usd(quote.escrowDueUsd)}
        </QuoteRow>
      </div>

      <OutcomeBlock title={t.outcomeSellout} body={t.outcomeSelloutBody}>
        <QuoteRow label={t.youReceiveWord} strong>
          {usd(quote.selloutSponsorTotalUsd)} ({t.netWord} {usd(quote.selloutSponsorNetUsd)})
        </QuoteRow>
        <QuoteRow label={t.platformWord}>{usd(quote.selloutPlatformShareUsd)}</QuoteRow>
      </OutcomeBlock>

      <OutcomeBlock title={t.outcomeThreshold} body={t.outcomeThresholdBody}>
        <QuoteRow label={t.youReceiveWord} strong>
          {usd(quote.thresholdSponsorTotalUsd)} ({t.netWord} {usd(quote.thresholdSponsorNetUsd)})
        </QuoteRow>
        <QuoteRow label={t.platformWord}>{usd(quote.thresholdPlatformShareUsd)}</QuoteRow>
      </OutcomeBlock>

      <OutcomeBlock title={t.outcomeRefund} body={t.outcomeRefundBody}>
        <QuoteRow label={t.youReceiveWord} strong>
          {usd(quote.refundEscrowBackUsd)} ({t.netWord} {usd(quote.refundSponsorNetUsd)})
        </QuoteRow>
        <QuoteRow label={t.buyersRefundedWord}><Num>{`< $${quote.thresholdRevenueUsd.toFixed(2)}`}</Num></QuoteRow>
      </OutcomeBlock>
    </div>
  );
}

// ---- Dashboard ---------------------------------------------------------------

function campaignStatusLabel(t: SponsorStrings, status: CampaignStatus): string {
  switch (status) {
    case "pending_review":
      return t.campaignStatusPendingReview;
    case "awaiting_escrow":
      return t.campaignStatusAwaitingEscrow;
    case "live":
      return t.campaignStatusLive;
    case "paused":
      return t.campaignStatusPaused;
    case "cancelled":
      return t.campaignStatusCancelled;
    case "completed":
      return t.campaignStatusCompleted;
    case "refunded":
      return t.campaignStatusRefunded;
    case "rejected":
      return t.campaignStatusRejected;
    case "expired":
      return t.campaignStatusExpired;
    default:
      return t.campaignStatusUnknown;
  }
}

function campaignTone(status: CampaignStatus): "gold" | "teal" | "coral" | "muted" | "violet" {
  switch (status) {
    case "live":
      return "teal";
    case "awaiting_escrow":
    case "pending_review":
      return "gold";
    case "rejected":
    case "expired":
      return "coral";
    case "completed":
      return "violet";
    default:
      return "muted";
  }
}


/** Dashboard earnings: total earned / escrow locked / pending share.
 *  Fixed-height stat boxes reserve the async section (no layout shift). */
function EarningsSummary({
  t,
  sponsor,
  campaigns,
}: {
  t: SponsorStrings;
  sponsor: Sponsor;
  campaigns: SponsorCampaign[];
}) {
  const summary = sponsorEarningsSummary(campaigns, sponsor);
  const stats = [
    { label: t.totalEarned, value: summary.totalEarnedUsd },
    { label: t.escrowLocked, value: summary.escrowLockedUsd },
    { label: t.pendingShare, value: summary.pendingShareUsd },
  ];
  return (
    <div style={{ ...cardStyle, display: "flex", flexDirection: "column", gap: 12, minHeight: 116 }}>
      <SectionHeader>{t.earningsTitle}</SectionHeader>
      <div style={{ display: "flex", gap: 10 }}>
        {stats.map((stat) => (
          <div
            key={stat.label}
            style={{
              flex: 1,
              minHeight: 64,
              background: "var(--surface-1)",
              border: "1px solid var(--hairline)",
              borderRadius: "var(--radius-sm)",
              padding: "10px 8px",
              textAlign: "center",
              display: "flex",
              flexDirection: "column",
              justifyContent: "center",
              gap: 2,
            }}
          >
            <div
              style={{
                fontFamily: "var(--font-heading)",
                fontSize: 15,
                fontWeight: 800,
                color: "var(--gold-text)",
              }}
            >
              <Num>${stat.value.toFixed(2)}</Num>
            </div>
            <div style={{ fontSize: 11, color: "var(--text-2)", lineHeight: 1.35 }}>{stat.label}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * Sales progress: sold/total bar with a draw-threshold tick, plus both
 * ratios in the caption (sold/threshold and sold/total). RTL-safe via
 * logical inset properties; the tick is decorative, numbers carry meaning.
 */
function SalesProgress({ t, campaign }: { t: SponsorStrings; campaign: SponsorCampaign }) {
  const progress = campaignSalesProgress(campaign);
  if (!progress) {
    // Reserve the same height the bar+caption will take once stats land.
    return (
      <div
        style={{
          minHeight: 44,
          display: "flex",
          alignItems: "center",
          fontSize: 12,
          color: "var(--text-2)",
        }}
        role="status"
      >
        {t.salesUnavailable}
      </div>
    );
  }
  const { sold, total, threshold } = progress;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6, minHeight: 44 }}>
      <div
        role="progressbar"
        aria-label={t.salesProgressLabel}
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={Math.min(sold, total)}
        aria-valuetext={`${sold}/${total}`}
        style={{
          position: "relative",
          height: 8,
          borderRadius: 100,
          background: "var(--surface-1)",
          overflow: "hidden",
        }}
      >
        <div
          aria-hidden="true"
          style={{
            position: "absolute",
            insetBlock: 0,
            insetInlineStart: 0,
            width: `${progress.soldPct}%`,
            borderRadius: 100,
            background: progress.thresholdMet
              ? "linear-gradient(90deg, var(--gold), var(--teal))"
              : "var(--gradient-gold)",
            transition: "width 0.5s ease",
          }}
        />
        {progress.thresholdTickPct != null && progress.thresholdTickPct < 100 && (
          <div
            aria-hidden="true"
            style={{
              position: "absolute",
              insetBlock: 0,
              insetInlineStart: `calc(${progress.thresholdTickPct}% - 1px)`,
              width: 2,
              background: "var(--text-1)",
            }}
          />
        )}
      </div>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          fontSize: 12,
          color: "var(--text-2)",
          flexWrap: "wrap",
          gap: 8,
        }}
      >
        <span>
          <Num>{`${sold}/${total}`}</Num> {t.soldWord} (<Num>{Math.round(progress.soldPct)}%</Num>)
          {threshold != null && (
            <>
              {" · "}
              {t.quoteThreshold} <Num>{threshold}</Num> (
              <Num>{Math.round(progress.thresholdPct ?? 0)}%</Num>)
            </>
          )}
        </span>
        {threshold != null && (
          <span style={{ color: progress.thresholdMet ? "var(--teal-text)" : "var(--text-2)", fontWeight: progress.thresholdMet ? 700 : 400 }}>
            {progress.thresholdMet ? (
              t.thresholdMet
            ) : (
              <>
                <Num>{progress.toThreshold}</Num> {t.ticketsToThreshold}
              </>
            )}
          </span>
        )}
      </div>
    </div>
  );
}

function CampaignCard({
  t,
  campaign,
  balanceUsd,
  limits,
  capUsd,
  canAct,
  channelName,
  onSaved,
  onEscrowDone,
  onUnavailable,
}: {
  t: SponsorStrings;
  campaign: SponsorCampaign;
  balanceUsd: number | null;
  limits: SponsorEconomics;
  capUsd: number;
  canAct: boolean;
  channelName?: string;
  onSaved: (campaign: SponsorCampaign | null) => void;
  onEscrowDone: () => void;
  onUnavailable: () => void;
}) {
  const { strings } = useLanguage();
  const now = useNow(30_000);
  const share = projectedShareUsd(campaign);
  const showShareKit =
    campaign.status === "live" ||
    campaign.status === "paused" ||
    (campaign.status === "awaiting_escrow" && Boolean(campaign.shareLink));

  return (
    <article style={{ ...cardStyle, display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", gap: 12, alignItems: "flex-start" }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontFamily: "var(--font-heading)", fontSize: 15, fontWeight: 700, color: "var(--text-1)", lineHeight: 1.3 }}>
            {campaign.title}
          </div>
          {campaign.prizeValueUsd != null && (
            <div style={{ fontSize: 13, color: "var(--gold-text)", fontWeight: 700, marginTop: 2 }}>
              {t.prizeWord}: <Num>${campaign.prizeValueUsd.toFixed(2)}</Num>
            </div>
          )}
        </div>
        <Pill label={campaignStatusLabel(t, campaign.status)} tone={campaignTone(campaign.status)} />
      </div>

      {campaign.note && (
        <p style={mutedStyle}>
          <strong style={{ color: "var(--text-1)" }}>{t.noteLabel}:</strong> {campaign.note}
        </p>
      )}

      {(["live", "paused", "completed"].includes(campaign.status) ||
        (campaign.status === "awaiting_escrow" && campaignSalesProgress(campaign) != null)) && (
        <SalesProgress t={t} campaign={campaign} />
      )}

      <div style={{ display: "flex", gap: 16, flexWrap: "wrap", fontSize: 12, color: "var(--text-2)" }}>
        {campaign.stats?.entries != null && (
          <span>
            <Num>{campaign.stats.entries}</Num> {t.entriesWord}
          </span>
        )}
        {campaign.stats?.revenueUsd != null && (
          <span>
            {t.revenueWord}: <Num>${campaign.stats.revenueUsd.toFixed(2)}</Num>
          </span>
        )}
        {share != null && (campaign.status === "live" || campaign.status === "completed" || campaign.status === "paused") && (
          <span>
            {t.earningsWord}: <Num>${share.toFixed(2)}</Num>
          </span>
        )}
        {campaign.endsAt != null && campaign.endsAt > now && campaign.status === "live" && (
          <span>
            {t.timeLeftWord}: <Countdown msRemaining={campaign.endsAt - now} common={strings.common} style="words" />
          </span>
        )}
      </div>

      {campaign.shareHeld && (
        <p
          role="status"
          style={{
            margin: 0,
            fontSize: 12,
            lineHeight: 1.5,
            color: "var(--coral-text)",
            background: "rgba(255,107,74,0.1)",
            border: "1px solid var(--hairline)",
            borderRadius: "var(--radius-sm)",
            padding: "10px 12px",
            display: "flex",
            gap: 8,
          }}
        >
          <IconLock size={15} style={{ flexShrink: 0, marginTop: 1 }} />
          <span>
            {t.heldShareNote}
            {campaign.heldShareUsd != null && (
              <>
                {" "}
                {t.heldShareAmount}: <Num>${campaign.heldShareUsd.toFixed(2)}</Num>
              </>
            )}
          </span>
        </p>
      )}

      {campaign.status === "awaiting_escrow" && campaign.escrowStatus === "pending_review" && (
        <p role="status" style={mutedStyle}>{t.receiptUnderReview}</p>
      )}

      {campaign.status === "awaiting_escrow" && campaign.escrowStatus !== "pending_review" && (
        <>
          {campaign.escrowExpiresAt != null ? (
            <p style={{ ...mutedStyle, fontSize: 12 }}>
              {t.escrowExpiresIn}{" "}
              <Countdown
                msRemaining={Math.max(0, campaign.escrowExpiresAt - now)}
                common={strings.common}
                style="words"
              />
            </p>
          ) : (
            <p style={{ ...mutedStyle, fontSize: 12 }}>{t.escrowWindowNote}</p>
          )}
          <EscrowPanel
            t={t}
            campaign={campaign}
            balanceUsd={balanceUsd}
            onDone={onEscrowDone}
            onUnavailable={onUnavailable}
          />
        </>
      )}

      {showShareKit && <ShareKit t={t} campaign={campaign} />}

      {campaign.status === "live" && (
        <>
          <ShareKitPanel t={t} campaign={campaign} channelName={channelName} />
          <AnalyticsPanel t={t} campaignId={campaign.id} />
          <ChannelPostsToggle t={t} campaignId={campaign.id} />
        </>
      )}

      <CampaignActions
        t={t}
        campaign={campaign}
        limits={limits}
        capUsd={capUsd}
        canAct={canAct}
        onSaved={onSaved}
        onChanged={onEscrowDone}
        onUnavailable={onUnavailable}
      />
    </article>
  );
}

function CampaignActions({
  t,
  campaign,
  limits,
  capUsd,
  canAct,
  onSaved,
  onChanged,
  onUnavailable,
}: {
  t: SponsorStrings;
  campaign: SponsorCampaign;
  limits: SponsorEconomics;
  capUsd: number;
  canAct: boolean;
  onSaved: (campaign: SponsorCampaign | null) => void;
  onChanged: () => void;
  onUnavailable: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { status, rawStatus } = campaign;

  const canEdit = canAct && status === "pending_review";
  const action =
    status === "pending_review" || (status === "awaiting_escrow" && campaign.escrowStatus !== "pending_review")
      ? { path: "cancel", label: t.cancelCampaign, confirm: true }
      : canAct && (status === "rejected" || status === "expired" || (status === "cancelled" && rawStatus !== "voided"))
        ? { path: "resubmit", label: t.resubmitCampaign, confirm: false }
        : status === "live" && !campaign.endRequested
          ? { path: "request-end", label: t.requestEnd, confirm: true }
          : null;

  async function run(path: string) {
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch(`/api/sponsor/campaigns/${encodeURIComponent(campaign.id)}/${path}`, {
        method: "POST",
        body: {},
      });
      if (res.status === 404 || res.status === 501) {
        onUnavailable();
        return;
      }
      if (!res.ok) {
        setError(await errorMessage(res, t, t.actionFailed));
        return;
      }
      haptic("success");
      setConfirming(false);
      onChanged();
    } catch {
      setError(t.actionFailed);
    } finally {
      setBusy(false);
    }
  }

  if (editing) {
    return (
      <CampaignForm
        t={t}
        capUsd={capUsd}
        limits={limits}
        initial={campaign}
        onClose={() => setEditing(false)}
        onCreated={onSaved}
        onUnavailable={onUnavailable}
      />
    );
  }

  return (
    <>
      {status === "live" && campaign.endRequested && <p style={mutedStyle}>{t.endRequested}</p>}
      {(canEdit || action) && (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {canEdit && (
            <button type="button" className="btn-ghost" onClick={() => setEditing(true)}>
              {t.editCampaign}
            </button>
          )}
          {action && (
            <button
              type="button"
              className="btn-ghost"
              disabled={busy}
              onClick={() => {
                haptic("tap");
                if (action.confirm && !confirming) setConfirming(true);
                else void run(action.path);
              }}
            >
              {confirming ? t.tapToConfirm : action.label}
            </button>
          )}
          {confirming && (
            <button type="button" className="btn-ghost" onClick={() => setConfirming(false)}>
              {t.keepCampaign}
            </button>
          )}
        </div>
      )}
      {error && (
        <p role="alert" style={errorStyle}>
          {error}
        </p>
      )}
    </>
  );
}

function EscrowPanel({
  t,
  campaign,
  balanceUsd,
  onDone,
  onUnavailable,
}: {
  t: SponsorStrings;
  campaign: SponsorCampaign;
  balanceUsd: number | null;
  onDone: () => void;
  onUnavailable: () => void;
}) {
  const [method, setMethod] = useState<"wallet" | "manual">("wallet");
  const [receipt, setReceipt] = useState("");
  const [note, setNote] = useState("");
  const [errors, setErrors] = useState<Set<string>>(new Set());
  const [submitting, setSubmitting] = useState(false);
  const [success, setSuccess] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  // One idempotency key per campaign+method attempt, reused on retry so a
  // flaky network cannot double-deposit escrow.
  const keysRef = useRef<Map<string, string>>(new Map());
  const due = campaign.escrowDueUsd ?? campaign.prizeValueUsd ?? 0;
  const walletOk = canPayEscrowFromWallet(balanceUsd, due);

  async function submit() {
    if (method === "manual") {
      const errs = validateManualEscrow(receipt, note);
      if (errs.length > 0) {
        setErrors(new Set(errs));
        haptic("warning");
        return;
      }
    }
    if (method === "wallet" && !walletOk) return;
    setErrors(new Set());
    setFailure(null);
    setSubmitting(true);
    const keyName = `${campaign.id}:${method}`;
    if (!keysRef.current.has(keyName)) keysRef.current.set(keyName, newIdempotencyKey());
    const key = keysRef.current.get(keyName)!;
    try {
      const res = await apiFetch(`/api/sponsor/campaigns/${encodeURIComponent(campaign.id)}/escrow`, {
        method: "POST",
        headers: { "Idempotency-Key": key },
        body:
          method === "wallet"
            ? { method: "wallet" }
            : { method: "manual", receiptReference: receipt.trim(), note: note.trim() || undefined },
      });
      if (res.status === 404 || res.status === 501) {
        onUnavailable();
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      keysRef.current.delete(keyName);
      haptic("success");
      setSuccess(method === "wallet" ? t.escrowSuccessWallet : t.escrowSuccessManual);
      onDone();
    } catch {
      setFailure(t.escrowFailed);
    } finally {
      setSubmitting(false);
    }
  }

  if (success) {
    return (
      <p role="status" style={{ margin: 0, fontSize: 13, color: "var(--teal-text)", fontWeight: 600, display: "flex", gap: 8, lineHeight: 1.5 }}>
        <IconCheck size={16} style={{ flexShrink: 0, marginTop: 1 }} /> {success}
      </p>
    );
  }

  return (
    <div
      style={{
        background: "var(--surface-1)",
        border: "1px solid var(--hairline)",
        borderRadius: "var(--radius-sm)",
        padding: 12,
        display: "flex",
        flexDirection: "column",
        gap: 12,
      }}
    >
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 12 }}>
        <span style={{ fontSize: 13, fontWeight: 700, color: "var(--text-1)" }}>{t.escrowTitle}</span>
        <span style={{ fontSize: 14, fontWeight: 800, color: "var(--gold-text)" }}>
          {t.escrowDueWord}: <Num>${due.toFixed(2)}</Num>
        </span>
      </div>

      <div role="group" aria-label={t.escrowTitle} style={{ display: "flex", border: "1px solid var(--border)", borderRadius: "var(--radius-sm)", overflow: "hidden" }}>
        {(["wallet", "manual"] as const).map((m) => (
          <button
            key={m}
            type="button"
            aria-pressed={method === m}
            onClick={() => {
              haptic("select");
              setMethod(m);
            }}
            style={{
              flex: 1,
              minHeight: 44,
              padding: "10px 0",
              fontSize: 13,
              fontWeight: 600,
              border: "none",
              cursor: "pointer",
              background: method === m ? "var(--accent)" : "var(--card)",
              color: method === m ? "#3D2C05" : "var(--text-secondary)",
            }}
          >
            {m === "wallet" ? t.escrowWallet : t.escrowManual}
          </button>
        ))}
      </div>

      {method === "wallet" ? (
        <>
          <p style={mutedStyle}>
            {t.escrowBalance}:{" "}
            {balanceUsd != null ? <Num>${balanceUsd.toFixed(2)}</Num> : "—"}
          </p>
          {!walletOk && balanceUsd != null && (
            <p role="alert" style={{ ...errorStyle, display: "flex", gap: 6 }}>
              <IconAlertTriangle size={15} style={{ flexShrink: 0, marginTop: 1 }} /> {t.escrowInsufficient}
            </p>
          )}
        </>
      ) : (
        <>
          <Field
            id={`escrow-receipt-${campaign.id}`}
            label={t.escrowReceipt}
            error={errors.has("receipt") ? t.errReceipt : undefined}
          >
            <input
              id={`escrow-receipt-${campaign.id}`}
              value={receipt}
              aria-invalid={errors.has("receipt")}
              onChange={(e) => setReceipt(e.target.value)}
              style={inputStyle}
            />
            <span style={{ fontSize: 11, color: "var(--text-3)" }}>{t.escrowReceiptHint}</span>
          </Field>
          <Field
            id={`escrow-note-${campaign.id}`}
            label={`${t.escrowNote} (${t.optionalWord})`}
            error={errors.has("note") ? t.errNote : undefined}
          >
            <input
              id={`escrow-note-${campaign.id}`}
              value={note}
              aria-invalid={errors.has("note")}
              onChange={(e) => setNote(e.target.value)}
              style={inputStyle}
            />
          </Field>
        </>
      )}

      {failure && (
        <p role="alert" style={errorStyle}>
          {failure}
        </p>
      )}
      <button
        type="button"
        className="btn-gold"
        disabled={submitting || (method === "wallet" && !walletOk)}
        onClick={() => void submit()}
        style={{ width: "100%", fontSize: 14 }}
      >
        {submitting ? t.escrowSubmitting : method === "wallet" ? t.escrowPayWallet : t.escrowSubmitManual}
      </button>
    </div>
  );
}

function ShareKit({ t, campaign }: { t: SponsorStrings; campaign: SponsorCampaign }) {
  const { language } = useLanguage();
  const [variant, setVariant] = useState<ShareVariantKind>("prize");
  const link = campaignDeepLink(campaign);
  const postFor = (lang: Language) =>
    channelPostVariants(lang, campaign, link).find((v) => v.kind === variant)?.text ??
    channelPostText(lang, campaign, link);
  const preview = postFor(language);
  const variantLabels: Record<ShareVariantKind, string> = {
    short: t.shareVariantShort,
    prize: t.shareVariantPrize,
    deadline: t.shareVariantDeadline,
  };

  async function share() {
    haptic("tap");
    try {
      if (navigator.share) {
        await navigator.share({ title: campaign.title, text: preview, url: link });
        return;
      }
    } catch {
      return; // share sheet dismissed
    }
    window.open(
      `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(preview)}`,
      "_blank",
      "noopener,noreferrer",
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <SectionHeader>{t.shareTitle}</SectionHeader>
      <div
        style={{
          background: "var(--surface-1)",
          border: "1px dashed var(--hairline)",
          borderRadius: "var(--radius-sm)",
          padding: "10px 12px",
          fontSize: 13,
          color: "var(--gold-text)",
          wordBreak: "break-all",
        }}
      >
        <span style={{ display: "block", fontSize: 11, color: "var(--text-2)", marginBottom: 4 }}>{t.shareLinkLabel}</span>
        <Ltr>{link}</Ltr>
      </div>
      <div
        role="group"
        aria-label={t.shareVariantsLabel}
        style={{ display: "flex", gap: 8, flexWrap: "wrap" }}
      >
        {(Object.keys(variantLabels) as ShareVariantKind[]).map((kind) => (
          <button
            key={kind}
            type="button"
            className="chip"
            data-active={variant === kind}
            aria-pressed={variant === kind}
            onClick={() => {
              haptic("select");
              setVariant(kind);
            }}
          >
            {variantLabels[kind]}
          </button>
        ))}
      </div>
      {/* Reserved preview height so switching variants doesn't shift the card. */}
      <p
        aria-live="polite"
        style={{
          margin: 0,
          minHeight: 96,
          background: "var(--surface-1)",
          border: "1px solid var(--hairline)",
          borderRadius: "var(--radius-sm)",
          padding: "10px 12px",
          fontSize: 13,
          lineHeight: 1.55,
          color: "var(--text-1)",
          whiteSpace: "pre-wrap",
        }}
      >
        {preview}
      </p>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <CopyButton text={link} label={t.copyLink} copiedLabel={t.copied} />
        {LANGUAGE_LIST.map((l) => (
          <CopyButton key={l.code} text={postFor(l.code)} label={t.copyPost[l.code]} copiedLabel={t.copied} />
        ))}
        <button
          type="button"
          className="btn-ghost"
          onClick={() => void share()}
          style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13 }}
        >
          <IconShare size={15} aria-hidden="true" /> {t.shareCta}
        </button>
      </div>
    </div>
  );
}
