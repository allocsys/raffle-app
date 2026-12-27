// Public sponsor profile (Raffle Hub polish): reached by tapping the sponsor
// on ItemDetail. GET /api/sponsors/:username lands in parallel (Charlie);
// 404/501 degrade to the summary already on the item payload plus an honest
// unavailable note instead of blanking. Module cache (Wallet pattern) so
// revisiting renders instantly with no skeleton/layout shift.
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { IconChevronRight, IconExternalLink, IconShieldCheck } from "@tabler/icons-react";
import { SponsorAvatar } from "@/components/ItemCard";
import { EmptyState, ErrorState, SectionHeader } from "@/components/ui";
import { apiFetch } from "@/lib/api";
import { useLanguage, Ltr, Num } from "@/lib/i18n";
import { formatGrouped } from "@/lib/wallet";
import {
  campaignSalesProgress,
  channelUrl,
  isHttpsUrl,
  mergeSponsorProfile,
  normalizeSponsorProfile,
  sponsorProfileFromSummary,
  type ItemSponsor,
  type PublicSponsorProfile,
  type SponsorCampaign,
} from "@/lib/sponsor";
import { haptic } from "@/lib/telegram";

// Successful profiles only: a degraded (404/501) result must not stick for
// the whole session once the endpoint deploys.
const profileCache = new Map<string, PublicSponsorProfile>();

/** Test-only: drop cached profiles between cases. */
export function clearSponsorProfileCacheForTests(): void {
  profileCache.clear();
}

interface SponsorProfileProps {
  username: string;
  /** Summary from the item payload, shown instantly / on degradation. */
  summary?: ItemSponsor | null;
  onBack?: () => void;
  onSelectItem?: (itemId: string) => void;
}

type LoadState = "loading" | "ready" | "unavailable" | "error";

const cardStyle: CSSProperties = {
  background: "var(--card)",
  border: "1px solid var(--hairline)",
  borderRadius: "var(--radius-card)",
  padding: 16,
  boxShadow: "var(--shadow-card)",
};

export function SponsorProfile({ username, summary, onBack, onSelectItem }: SponsorProfileProps) {
  const { strings, dir, language } = useLanguage();
  const t = strings.sponsor;
  const cacheKey = username.toLowerCase();
  const [profile, setProfile] = useState<PublicSponsorProfile | null>(
    () => profileCache.get(cacheKey) ?? null,
  );
  const [state, setState] = useState<LoadState>(profileCache.has(cacheKey) ? "ready" : "loading");
  const [reloadKey, setReloadKey] = useState(0);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    if (!profileCache.has(cacheKey)) setState("loading");
    try {
      const res = await apiFetch(`/api/sponsors/${encodeURIComponent(username)}`, {
        cacheTtlMs: 30_000,
        forceRefresh: reloadKey > 0,
      });
      if (res.status === 404 || res.status === 501) {
        if (mountedRef.current) setState("unavailable");
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const parsed = normalizeSponsorProfile(await res.json().catch(() => null), username);
      if (!parsed) {
        if (mountedRef.current) setState("unavailable");
        return;
      }
      profileCache.set(cacheKey, parsed);
      if (mountedRef.current) {
        setProfile(parsed);
        setState("ready");
      }
    } catch {
      // A cached profile stays on screen; only a cold load surfaces an error.
      if (mountedRef.current && !profileCache.has(cacheKey)) setState("error");
    }
    // reloadKey intentionally re-runs the fetch on retry.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [username, cacheKey, reloadKey]);

  useEffect(() => {
    void load();
  }, [load]);

  // What renders: fetched profile merged over the item summary; while
  // loading/unavailable/error the summary alone (reserved heights below keep
  // the layout identical either way).
  const shown: PublicSponsorProfile = profile
    ? mergeSponsorProfile(profile, summary)
    : sponsorProfileFromSummary(summary, username);
  const hasSummary = Boolean(summary?.channelTitle || summary?.username);
  const showSkeleton = state === "loading" && !profile && !hasSummary;
  const url = channelUrl(shown.username ?? username);

  return (
    <div
      className="screen-enter"
      style={{ display: "flex", flexDirection: "column", gap: 18, paddingTop: 16, paddingBottom: 8 }}
    >
      <button
        type="button"
        onClick={() => {
          haptic("tap");
          onBack?.();
        }}
        style={{
          background: "none",
          border: "none",
          color: "var(--text-2)",
          fontSize: 13,
          cursor: "pointer",
          padding: "0 8px",
          marginInlineStart: -8,
          minHeight: 44,
          minWidth: 44,
          textAlign: "start",
          alignSelf: "flex-start",
        }}
      >
        {dir === "rtl" ? "→" : "←"} {t.back}
      </button>

      {showSkeleton ? (
        <div
          style={{ display: "flex", flexDirection: "column", gap: 18 }}
          role="status"
          aria-label={t.profileLoading}
        >
          {/* Heights match the header card + campaign rows below. */}
          <div className="skeleton" style={{ height: 208, borderRadius: "var(--radius-card)" }} />
          <div className="skeleton" style={{ height: 20, width: 120 }} />
          <div className="skeleton" style={{ height: 84, borderRadius: "var(--radius-card)" }} />
          <div className="skeleton" style={{ height: 84, borderRadius: "var(--radius-card)" }} />
        </div>
      ) : state === "error" && !hasSummary && !profile ? (
        <ErrorState message={t.profileLoadError} onRetry={() => setReloadKey((k) => k + 1)} />
      ) : (
        <>
          <header
            style={{
              ...cardStyle,
              background: "var(--gradient-hero)",
              display: "flex",
              flexDirection: "column",
              gap: 14,
              minHeight: 208,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
              <SponsorAvatar
                sponsor={{
                  channelTitle: shown.channelTitle,
                  username: shown.username,
                  avatarUrl: shown.avatarUrl,
                }}
                size={64}
              />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div
                  style={{
                    fontSize: 11,
                    color: "var(--text-2)",
                    textTransform: "uppercase",
                    letterSpacing: "0.06em",
                    fontWeight: 700,
                  }}
                >
                  {t.detailSponsorTitle}
                </div>
                <h2
                  style={{
                    fontFamily: "var(--font-heading)",
                    fontSize: 20,
                    fontWeight: 800,
                    color: "var(--text-1)",
                    margin: "2px 0 0",
                    lineHeight: 1.25,
                    overflowWrap: "anywhere",
                  }}
                >
                  {shown.channelTitle ?? (shown.username ? `@${shown.username}` : username)}
                </h2>
                {shown.username && shown.channelTitle && (
                  <div style={{ fontSize: 13, color: "var(--text-2)", marginTop: 2 }}>
                    <Ltr>@{shown.username}</Ltr>
                  </div>
                )}
              </div>
              <span
                style={{
                  background: "rgba(124,92,255,0.16)",
                  color: "var(--violet-text)",
                  fontSize: 11,
                  fontWeight: 700,
                  padding: "4px 10px",
                  borderRadius: 100,
                  whiteSpace: "nowrap",
                }}
              >
                {strings.itemCard.sponsored}
              </span>
            </div>

            {/* Always three stat boxes (— when unknown) so async stats never
                shift the layout. */}
            <div style={{ display: "flex", gap: 10 }}>
              <StatBox
                label={t.detailSubscribers}
                value={
                  shown.subscriberCount != null ? (
                    <Num>{formatGrouped(shown.subscriberCount, language)}</Num>
                  ) : undefined
                }
              />
              <StatBox
                label={t.detailCampaignsRun}
                value={shown.campaignsRun != null ? <Num>{shown.campaignsRun}</Num> : undefined}
              />
              <StatBox
                label={t.detailPrizesPaid}
                value={
                  shown.prizesPaidUsd != null ? (
                    <Num>${shown.prizesPaidUsd.toFixed(2)}</Num>
                  ) : undefined
                }
              />
            </div>

            {url && (
              <a
                href={url}
                target="_blank"
                rel="noopener noreferrer"
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  fontSize: 13,
                  fontWeight: 600,
                  minHeight: 44,
                  alignSelf: "flex-start",
                }}
              >
                {t.viewChannel} <IconExternalLink size={15} aria-hidden="true" />
              </a>
            )}
          </header>

          {state === "unavailable" && (
            <p
              role="status"
              style={{ ...cardStyle, margin: 0, fontSize: 13, color: "var(--text-2)", lineHeight: 1.5 }}
            >
              {t.profileUnavailable}
            </p>
          )}
          {state === "error" && (
            <ErrorState message={t.profileLoadError} onRetry={() => setReloadKey((k) => k + 1)} />
          )}

          <section
            aria-label={t.profileCampaigns}
            style={{ display: "flex", flexDirection: "column", gap: 12, minHeight: 120 }}
          >
            <SectionHeader>{t.profileCampaigns}</SectionHeader>
            {state === "loading" && !profile ? (
              <div
                style={{ display: "flex", flexDirection: "column", gap: 12 }}
                role="status"
                aria-label={t.profileLoading}
              >
                <div className="skeleton" style={{ height: 84, borderRadius: "var(--radius-card)" }} />
                <div className="skeleton" style={{ height: 84, borderRadius: "var(--radius-card)" }} />
              </div>
            ) : shown.campaigns.length === 0 ? (
              <EmptyState headline={t.profileNoCampaigns} body={t.profileNoCampaignsBody} />
            ) : (
              shown.campaigns.map((campaign) => (
                <CampaignRow
                  key={campaign.itemId ?? campaign.id ?? campaign.title}
                  campaign={campaign}
                  onSelectItem={onSelectItem}
                />
              ))
            )}
          </section>
        </>
      )}
    </div>
  );
}

function StatBox({ label, value }: { label: string; value?: React.ReactNode }) {
  return (
    <div
      style={{
        flex: 1,
        minHeight: 64,
        background: "var(--card)",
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
        style={{ fontFamily: "var(--font-heading)", fontSize: 15, fontWeight: 800, color: "var(--text-1)" }}
      >
        {value ?? "—"}
      </div>
      <div style={{ fontSize: 11, color: "var(--text-2)" }}>{label}</div>
    </div>
  );
}

function CampaignRow({
  campaign,
  onSelectItem,
}: {
  campaign: SponsorCampaign;
  onSelectItem?: (itemId: string) => void;
}) {
  const { strings, dir } = useLanguage();
  const t = strings.sponsor;
  const itemId = campaign.itemId ?? (campaign.id || undefined);
  const progress = campaignSalesProgress(campaign);
  const statusLabel =
    campaign.status === "live"
      ? t.campaignStatusLive
      : campaign.status === "completed"
        ? t.campaignStatusCompleted
        : campaign.status === "paused"
          ? t.campaignStatusPaused
          : campaign.rawStatus;

  const content = (
    <>
      {campaign.imageUrl && isHttpsUrl(campaign.imageUrl) && (
        <span
          aria-hidden="true"
          style={{
            width: 48,
            height: 48,
            borderRadius: "var(--radius-sm)",
            background: "var(--surface-1)",
            overflow: "hidden",
            flexShrink: 0,
            display: "block",
          }}
        >
          <img
            src={campaign.imageUrl}
            alt=""
            loading="lazy"
            width={48}
            height={48}
            style={{ width: 48, height: 48, objectFit: "cover", display: "block" }}
            onError={(e) => {
              e.currentTarget.style.visibility = "hidden";
            }}
          />
        </span>
      )}
      <span style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 4 }}>
        <span
          style={{
            fontFamily: "var(--font-heading)",
            fontSize: 15,
            fontWeight: 700,
            color: "var(--text-1)",
            lineHeight: 1.3,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
        >
          {campaign.title}
        </span>
        <span
          style={{
            display: "flex",
            gap: 10,
            flexWrap: "wrap",
            fontSize: 12,
            color: "var(--text-2)",
            alignItems: "center",
          }}
        >
          {campaign.prizeValueUsd != null && (
            <span style={{ color: "var(--gold-text)", fontWeight: 700 }}>
              {t.prizeWord}: <Num>${campaign.prizeValueUsd.toFixed(2)}</Num>
            </span>
          )}
          {statusLabel && <span>{statusLabel}</span>}
          {progress && (
            <span>
              <Num>{`${progress.sold}/${progress.total}`}</Num> {t.soldWord}
            </span>
          )}
          {campaign.escrowStatus === "locked" && (
            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 3,
                color: "var(--teal-text)",
                fontWeight: 700,
              }}
            >
              <IconShieldCheck size={12} stroke={2} aria-hidden="true" /> {strings.itemCard.escrowed}
            </span>
          )}
        </span>
        {progress && (
          <span
            role="progressbar"
            aria-label={t.salesProgressLabel}
            aria-valuemin={0}
            aria-valuemax={progress.total}
            aria-valuenow={Math.min(progress.sold, progress.total)}
            aria-valuetext={`${progress.sold}/${progress.total}`}
            style={{
              position: "relative",
              display: "block",
              height: 7,
              borderRadius: 100,
              background: "var(--surface-1)",
              overflow: "hidden",
            }}
          >
            <span
              aria-hidden="true"
              style={{
                position: "absolute",
                insetBlock: 0,
                insetInlineStart: 0,
                width: `${progress.soldPct}%`,
                borderRadius: 100,
                background: "var(--gradient-gold)",
                transition: "width 0.5s ease",
              }}
            />
            {progress.thresholdTickPct != null && progress.thresholdTickPct < 100 && (
              <span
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
          </span>
        )}
      </span>
      {itemId && (
        <IconChevronRight
          size={18}
          aria-hidden="true"
          style={{
            color: "var(--text-3)",
            flexShrink: 0,
            transform: dir === "rtl" ? "scaleX(-1)" : undefined,
          }}
        />
      )}
    </>
  );

  const rowStyle: CSSProperties = {
    ...cardStyle,
    display: "flex",
    alignItems: "center",
    gap: 12,
    minHeight: 84,
    width: "100%",
    textAlign: "start",
  };

  if (!itemId || !onSelectItem) {
    return <div style={rowStyle}>{content}</div>;
  }
  return (
    <button
      type="button"
      aria-label={campaign.title}
      onClick={() => {
        haptic("tap");
        onSelectItem(itemId);
      }}
      style={{ ...rowStyle, cursor: "pointer", font: "inherit" }}
    >
      {content}
    </button>
  );
}
