// Profile tab, plain-language layout: identity header, money card (Add money /
// Take out), identity check (hidden once verified), invite friends, settings
// (language, messages, spending limits sheet), help, and channel owners last.
import { useCallback, useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { BottomSheet } from "@/components/ui";
import {
  IconBell, IconChevronRight, IconHandStop, IconFileText, IconHeadset, IconLanguage,
  IconPlayerPlay, IconShieldCheck, IconSpeakerphone, IconUsers,
} from "@tabler/icons-react";
import { useLanguage, Num, LANGUAGES, LANGUAGE_LIST, type Strings } from "@/lib/i18n";
import { getTelegramUser, haptic } from "@/lib/telegram";
import { apiFetch } from "@/lib/api";
import { normalizeKycStatus, type KycStatus } from "@/screens/Kyc";
import { normalizeLimits, safeExternalUrl, supportLink, usagePct, type LimitsPayload, type PendingLimit } from "@/lib/contracts";
import { usePaymentConfig } from "@/lib/paymentConfig";
import { normalizeSponsor, type Sponsor } from "@/lib/sponsor";
import { usePlatformRate } from "@/lib/platformRate";
import { formatGrouped, usdToToman } from "@/lib/wallet";
import {
  balanceSnapshot, memberSinceMs, normalizeNotificationPrefs, referralSummary,
  sponsorChipStatus, telegramIdentity,
  type BalanceSnapshot, type NotificationPrefs, type ReferralSummary,
} from "@/lib/profile";

// Keep in sync with apps/miniapp/package.json "version".
const APP_VERSION = "0.0.1";

interface SettingsProps {
  onOpenReferral?: () => void;
  onOpenKyc?: () => void;
  onOpenSponsor?: () => void;
  onReplayTutorial?: () => void;
  onOpenWallet?: () => void;
  onAddMoney?: () => void;
  onTakeOut?: () => void;
}

type LoadState = "loading" | "ready" | "error";

// Module cache: tab unmounts on switch; without it skeletons replayed and
// the layout jumped on every Profile open.
let profileCache: {
  balance: BalanceSnapshot | null;
  sponsor: Sponsor | null;
  sponsorState: LoadState;
  referral: ReferralSummary | null;
  memberSince: number | null;
  prefs: NotificationPrefs | null;
  kycStatus?: KycStatus;
} | null = null;

export function Settings({ onOpenReferral, onOpenKyc, onOpenSponsor, onReplayTutorial, onOpenWallet, onAddMoney, onTakeOut }: SettingsProps) {
  const { language, strings, setLanguage, dir } = useLanguage();
  const usdToTomanRate = usePlatformRate();
  const identity = telegramIdentity(getTelegramUser(), strings.settings.guest);
  const [photoOk, setPhotoOk] = useState(true);
  const [kycStatus, setKycStatus] = useState<KycStatus | "loading">(profileCache?.kycStatus ?? "loading");
  const [balance, setBalance] = useState<BalanceSnapshot | null>(profileCache?.balance ?? null);
  const [balanceState, setBalanceState] = useState<LoadState>(profileCache?.balance ? "ready" : "loading");
  const [sponsor, setSponsor] = useState<Sponsor | null>(profileCache?.sponsor ?? null);
  const [sponsorState, setSponsorState] = useState<LoadState>(profileCache?.sponsorState ?? "loading");
  const [referral, setReferral] = useState<ReferralSummary | null>(profileCache?.referral ?? null);
  const [memberSince, setMemberSince] = useState<number | null>(profileCache?.memberSince ?? null);
  const [limitsOpen, setLimitsOpen] = useState(false);
  const [spendLimit, setSpendLimit] = useState<LimitsPayload | null>(null);
  const closeLimits = useCallback(() => setLimitsOpen(false), []);
  const [openInfo, setOpenInfo] = useState<"terms" | "support" | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiFetch("/api/kyc")
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json().catch(() => null);
        if (cancelled) return;
        const status = normalizeKycStatus(data).status;
        setKycStatus(status);
        profileCache = { ...(profileCache ?? emptyCache()), kycStatus: status };
      })
      // A failed refresh keeps the last known status.
      .catch(() => { if (!cancelled) setKycStatus((s) => (s === "loading" ? "unknown" : s)); });
    apiFetch("/api/wallet")
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const snap = balanceSnapshot(await res.json().catch(() => null));
        if (cancelled) return;
        setBalance(snap);
        setBalanceState(snap ? "ready" : "error");
        profileCache = { ...(profileCache ?? emptyCache()), balance: snap };
      })
      .catch(() => { if (!cancelled) setBalanceState("error"); });
    apiFetch("/api/sponsor/me")
      .then(async (res) => {
        if (res.status === 404) {
          if (cancelled) return;
          setSponsor(null);
          setSponsorState("ready");
          profileCache = { ...(profileCache ?? emptyCache()), sponsor: null, sponsorState: "ready" };
          return;
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json().catch(() => null);
        if (cancelled) return;
        const next = normalizeSponsor(data);
        setSponsor(next);
        setSponsorState("ready");
        profileCache = { ...(profileCache ?? emptyCache()), sponsor: next, sponsorState: "ready" };
      })
      .catch(() => { if (!cancelled) setSponsorState("error"); });
    apiFetch("/api/referral")
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const summary = referralSummary(await res.json().catch(() => null));
        if (cancelled) return;
        setReferral(summary);
        profileCache = { ...(profileCache ?? emptyCache()), referral: summary };
      })
      .catch(() => { /* subtitle falls back to generic copy */ });
    apiFetch("/api/auth/me")
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const ms = memberSinceMs(await res.json().catch(() => null));
        if (cancelled) return;
        setMemberSince(ms);
        profileCache = { ...(profileCache ?? emptyCache()), memberSince: ms };
      })
      .catch(() => { /* member-since line stays hidden */ });
    return () => { cancelled = true; };
  }, []);

  // Row subtitle; refetched after the limits sheet closes.
  useEffect(() => {
    if (limitsOpen) return;
    let cancelled = false;
    apiFetch("/api/me/limits")
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = normalizeLimits(await res.json().catch(() => null));
        if (!cancelled) setSpendLimit(data);
      })
      .catch(() => { /* subtitle stays hidden */ });
    return () => { cancelled = true; };
  }, [limitsOpen]);

  const paymentConfig = usePaymentConfig();
  const termsUrl = safeExternalUrl(paymentConfig?.termsUrl) ?? safeExternalUrl(import.meta.env.VITE_TERMS_URL as string | undefined);
  const supportUrl = supportLink(paymentConfig) ?? safeExternalUrl(import.meta.env.VITE_SUPPORT_URL as string | undefined);

  const sponsorChip = sponsorChipStatus(sponsor, sponsorState);
  const sponsorChipLabel =
    sponsorChip === "verified" ? strings.sponsor.statusApproved
    : sponsorChip === "pending" ? strings.sponsor.statusPending
    : sponsorChip === "rejected" ? strings.sponsor.statusRejected
    : sponsorChip === "banned" ? strings.sponsor.statusBanned
    : sponsorChip === "unknown" ? strings.sponsor.statusUnknown
    : null;
  const kycChipLabel =
    kycStatus === "verified" ? strings.settings.verified
    : kycStatus === "pending" ? strings.settings.kycPending
    : kycStatus === "rejected" ? strings.settings.kycRejected
    : kycStatus === "none" ? strings.settings.kycNotSubmitted
    : kycStatus === "unknown" ? strings.settings.kycUnknown
    : null;

  const chevron = (
    <IconChevronRight size={18} stroke={1.75} color="var(--text-muted)" aria-hidden
      style={{ transform: dir === "rtl" ? "scaleX(-1)" : undefined, flexShrink: 0 }} />
  );

  const card: CSSProperties = {
    background: "var(--surface-2)", border: "1px solid var(--border)",
    borderRadius: "var(--radius-card)", overflow: "hidden", boxShadow: "var(--shadow-card)",
  };

  return (
    <div className="screen-enter" style={{ display: "flex", flexDirection: "column", gap: 16, marginTop: 16 }}>
      {/* Identity header */}
      <div style={{
        background: "var(--gradient-hero)", border: "1px solid var(--hairline)",
        borderRadius: "var(--radius-card)", padding: 18, boxShadow: "var(--shadow-card)",
        display: "flex", alignItems: "center", gap: 14, minHeight: 92,
      }}>
        {identity.photoUrl && photoOk ? (
          <img src={identity.photoUrl} alt="" width={64} height={64} onError={() => setPhotoOk(false)}
            style={{ width: 64, height: 64, borderRadius: "50%", objectFit: "cover", flexShrink: 0, border: "2px solid var(--gold)" }} />
        ) : (
          <div aria-hidden style={{
            width: 64, height: 64, borderRadius: "50%", background: "var(--gradient-gold)", color: "#3D2C05",
            display: "flex", alignItems: "center", justifyContent: "center",
            fontFamily: "var(--font-heading)", fontSize: 26, fontWeight: 800, flexShrink: 0,
          }}>{identity.initial}</div>
        )}
        <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
          <span style={{ fontFamily: "var(--font-heading)", fontSize: 19, fontWeight: 700, color: "var(--text-1)" }}>{identity.displayName}</span>
          {identity.handle && <span style={{ fontSize: 13, color: "var(--text-muted)" }} dir="ltr">{identity.handle}</span>}
          {memberSince != null && (
            <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
              {strings.settings.memberSince}{" "}
              <Num>{new Date(memberSince).toLocaleDateString(LANGUAGES[language].locale, { year: "numeric", month: "short" })}</Num>
            </span>
          )}
        </div>
      </div>

      {/* Money: balance (tap for Wallet) plus the two main actions */}
      <div style={{ ...card, padding: 14, display: "flex", flexDirection: "column", gap: 12 }}>
        <button onClick={() => { haptic("tap"); onOpenWallet?.(); }} aria-label={strings.settings.viewWallet}
          style={{ display: "flex", alignItems: "center", gap: 12, textAlign: "start", background: "transparent", border: "none", padding: 0, minHeight: 56 }}>
        <span style={{ flex: 1, minWidth: 0 }}>
          <span style={{ display: "block", fontSize: 12, color: "var(--text-muted)" }}>{strings.settings.yourMoney}</span>
          {balanceState === "loading" ? (
            <span className="skeleton" style={{ display: "block", width: 120, height: 26, marginTop: 4 }} role="status" aria-label={strings.common.loading} />
          ) : balance ? (
            <span style={{ display: "block", fontFamily: "var(--font-heading)", fontSize: 22, fontWeight: 800, color: "var(--text-1)", lineHeight: 1.25 }}>
              <Num>${balance.balanceUsd.toFixed(2)}</Num>
              <span style={{ fontSize: 12, fontWeight: 500, color: "var(--text-muted)", marginInlineStart: 8 }}>
                ≈ {formatGrouped(usdToToman(balance.balanceUsd, usdToTomanRate), language)} {strings.wallet.toman}
              </span>
            </span>
          ) : (
            <span style={{ display: "block", fontSize: 14, color: "var(--text-muted)", marginTop: 4 }}>{strings.wallet.loadError}</span>
          )}
        </span>
        {balance != null && balance.pendingCount > 0 && (
          <Chip tone="gold"><Num>{balance.pendingCount}</Num> {strings.settings.pendingWord}</Chip>
        )}
          {chevron}
        </button>
        <div style={{ display: "flex", gap: 10 }}>
          <button className="btn-gold" style={{ flex: 1, minHeight: 48 }} onClick={onAddMoney}>{strings.settings.addMoney}</button>
          <button className="btn-ghost" style={{ flex: 1, minHeight: 48, opacity: balance != null && balance.balanceUsd <= 0 ? 0.5 : 1 }} onClick={onTakeOut}
            disabled={balance != null && balance.balanceUsd <= 0}>{strings.settings.takeOut}</button>
        </div>
      </div>

      {/* Identity check: hidden while loading (no flash) and once verified */}
      {kycStatus !== "verified" && kycStatus !== "loading" && (
        <div style={card}>
        <MenuRow first
          icon={<IconShieldCheck size={19} stroke={1.75} color="var(--gold-text)" />}
          label={strings.settings.confirmIdentity}
          subtitle={strings.settings.kycOptional}
          chip={kycChipLabel
            ? <Chip tone={kycStatus === "rejected" ? "coral" : "muted"}>{kycChipLabel}</Chip>
            : <ChipSkeleton />}
          chevron={chevron}
          onClick={() => { haptic("tap"); onOpenKyc?.(); }} />
        </div>
      )}

      <div style={card}>
        <MenuRow first
          icon={<IconUsers size={19} stroke={1.75} color="var(--gold-text)" />}
          label={strings.settings.inviteFriends}
          subtitle={referral ? undefined : strings.settings.referralSub}
          subtitleNode={referral ? (
            <span><Num>{referral.invited}</Num> {strings.settings.invitedWord} · <Num>${referral.earnedUsd.toFixed(2)}</Num> {strings.referral.earnedLabel}</span>
          ) : undefined}
          chevron={chevron}
          onClick={() => { haptic("tap"); onOpenReferral?.(); }} />
      </div>

      <Group label={strings.settings.groupPreferences}>
        <div style={{ padding: "12px 14px", minHeight: 56 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <IconBadge><IconLanguage size={19} stroke={1.75} color="var(--gold-text)" /></IconBadge>
            <span style={{ flex: 1, fontSize: 14, fontWeight: 600, color: "var(--text-1)" }}>{strings.settings.language}</span>
          </div>
          <div role="group" aria-label={strings.settings.language}
            style={{ marginTop: 10, display: "flex", border: "1px solid var(--border)", borderRadius: "var(--radius-sm)", overflow: "hidden" }}>
            {LANGUAGE_LIST.map((l) => (
              <LanguagePillButton key={l.code} active={language === l.code} onClick={() => { haptic("select"); setLanguage(l.code); }} label={l.nativeName} />
            ))}
          </div>
        </div>
        <NotificationsRow chevron={chevron} />
        <MenuRow
          icon={<IconHandStop size={19} stroke={1.75} color="var(--gold-text)" />}
          label={strings.settings.spendingLimits}
          subtitle={spendLimit ? limitsSummary(spendLimit, strings.settings) : undefined}
          chevron={chevron}
          onClick={() => { haptic("tap"); setLimitsOpen(true); }} />
      </Group>

      <Group label={strings.settings.groupHelp}>
        <MenuRow first
          icon={<IconHeadset size={19} stroke={1.75} color="var(--gold-text)" />}
          label={strings.settings.support}
          chevron={chevron}
          onClick={() => {
            haptic("tap");
            if (supportUrl) window.open(supportUrl, "_blank", "noopener,noreferrer");
            else setOpenInfo(openInfo === "support" ? null : "support");
          }} />
        <MenuRow
          icon={<IconPlayerPlay size={19} stroke={1.75} color="var(--gold-text)" />}
          label={strings.settings.replayTutorial}
          chevron={chevron}
          onClick={() => { haptic("tap"); onReplayTutorial?.(); }} />
        <MenuRow
          icon={<IconFileText size={19} stroke={1.75} color="var(--gold-text)" />}
          label={strings.settings.terms}
          chevron={chevron}
          onClick={() => {
            haptic("tap");
            if (termsUrl) window.open(termsUrl, "_blank", "noopener,noreferrer");
            else setOpenInfo(openInfo === "terms" ? null : "terms");
          }} />
      </Group>

      <div style={card}>
        <MenuRow first
          icon={<IconSpeakerphone size={19} stroke={1.75} color="var(--gold-text)" />}
          label={strings.settings.ownChannel}
          subtitle={strings.settings.ownChannelSub}
          chip={sponsorChip === "none" ? undefined : sponsorChipLabel
            ? <Chip tone={sponsorChip === "verified" ? "success" : sponsorChip === "banned" || sponsorChip === "rejected" ? "coral" : "muted"}>{sponsorChipLabel}</Chip>
            : <ChipSkeleton />}
          chevron={chevron}
          onClick={() => { haptic("tap"); onOpenSponsor?.(); }} />
      </div>
      {limitsOpen && createPortal(
        <BottomSheet title={strings.settings.spendingLimits} closeLabel={strings.wallet.closeWord} onClose={closeLimits}>
          <LimitsSection />
        </BottomSheet>,
        document.body,
      )}
      {openInfo && (
        <p style={{ fontSize: 13, color: "var(--text-muted)", margin: 0, lineHeight: 1.5 }}>
          {openInfo === "terms" ? strings.settings.termsUnavailable : strings.settings.supportUnavailable}
        </p>
      )}

      <p style={{ textAlign: "center", fontSize: 12, color: "var(--text-muted)", margin: "4px 0 8px" }}>
        Spinlet · {strings.settings.versionWord} <Num>{APP_VERSION}</Num>
      </p>
    </div>
  );
}

function limitsSummary(limits: LimitsPayload, t: Strings["settings"]): string {
  const parts = [
    limits.dailyTicketSpendLimitUsd != null ? `${t.ticketsWord} $${limits.dailyTicketSpendLimitUsd}` : null,
    limits.dailyDepositLimitUsd != null ? `${t.depositWord} $${limits.dailyDepositLimitUsd}` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : t.noLimitWord;
}

function emptyCache(): NonNullable<typeof profileCache> {
  return { balance: null, sponsor: null, sponsorState: "loading", referral: null, memberSince: null, prefs: null };
}

function NotificationsRow({ chevron }: { chevron: ReactNode }) {
  const { strings } = useLanguage();
  const [open, setOpen] = useState(false);
  const [prefs, setPrefs] = useState<NotificationPrefs | null>(profileCache?.prefs ?? null);
  const [loadError, setLoadError] = useState(false);

  useEffect(() => {
    if (!open || prefs) return;
    let cancelled = false;
    apiFetch("/api/me/notification-preferences")
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const next = normalizeNotificationPrefs(await res.json().catch(() => null));
        if (cancelled) return;
        setPrefs(next);
        profileCache = { ...(profileCache ?? emptyCache()), prefs: next };
      })
      .catch(() => { if (!cancelled) setLoadError(true); });
    return () => { cancelled = true; };
  }, [open, prefs]);

  async function toggle(key: keyof NotificationPrefs) {
    if (!prefs) return;
    const next = { ...prefs, [key]: !prefs[key] };
    setPrefs(next);
    haptic("select");
    try {
      const res = await apiFetch("/api/me/notification-preferences", { method: "PUT", body: { [key]: next[key] } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const saved = normalizeNotificationPrefs(await res.json().catch(() => null));
      setPrefs(saved);
      profileCache = { ...(profileCache ?? emptyCache()), prefs: saved };
    } catch {
      setPrefs(prefs);
      haptic("error");
    }
  }

  const rows: { key: keyof NotificationPrefs; label: string }[] = [
    { key: "drawResults", label: strings.settings.notifDrawResults },
    { key: "walletActivity", label: strings.settings.notifWalletActivity },
    { key: "marketing", label: strings.settings.notifMarketing },
  ];

  return (
    <div style={{ borderTop: "1px solid var(--border)" }}>
      <button onClick={() => { haptic("tap"); setOpen(!open); }} aria-expanded={open}
        style={{
          width: "100%", display: "flex", alignItems: "center", gap: 12,
          background: "transparent", border: "none", padding: "12px 14px", minHeight: 56, textAlign: "start",
        }}>
        <IconBadge><IconBell size={19} stroke={1.75} color="var(--gold-text)" /></IconBadge>
        <span style={{ flex: 1, minWidth: 0 }}>
          <span style={{ display: "block", fontSize: 14, fontWeight: 600, color: "var(--text-1)" }}>{strings.settings.notifications}</span>
          <span style={{ display: "block", fontSize: 12, color: "var(--text-muted)", marginTop: 1 }}>{strings.settings.notificationsSub}</span>
        </span>
        <span style={{ transform: open ? "rotate(90deg)" : undefined, transition: "transform 0.2s ease", display: "inline-flex" }}>{chevron}</span>
      </button>
      {open && (
        <div style={{ padding: "0 14px 12px", display: "flex", flexDirection: "column", gap: 4 }}>
          {loadError ? (
            <p style={{ fontSize: 13, color: "var(--coral-text)", margin: 0 }}>{strings.settings.kycUnknown}</p>
          ) : !prefs ? (
            <div className="skeleton" style={{ height: 132 }} role="status" aria-label={strings.common.loading} />
          ) : rows.map(({ key, label }) => (
            <button key={key} role="switch" aria-checked={prefs[key]} aria-label={label}
              onClick={() => void toggle(key)}
              style={{
                display: "flex", alignItems: "center", justifyContent: "space-between",
                background: "var(--surface-1)", border: "1px solid var(--border)",
                borderRadius: "var(--radius-sm)", padding: "10px 12px", minHeight: 48, textAlign: "start",
              }}>
              <span style={{ fontSize: 14, color: "var(--text-1)" }}>{label}</span>
              <span aria-hidden style={{
                width: 46, height: 26, borderRadius: 100, flexShrink: 0, position: "relative",
                background: prefs[key] ? "var(--gradient-gold)" : "var(--border)", transition: "background 0.2s ease",
              }}>
                <span style={{
                  position: "absolute", top: 3, insetInlineStart: prefs[key] ? 23 : 3,
                  width: 20, height: 20, borderRadius: "50%", background: "#fff",
                  boxShadow: "0 1px 3px rgba(0,0,0,0.35)", transition: "inset-inline-start 0.2s ease",
                }} />
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section aria-label={label}>
      <SectionLabel>{label}</SectionLabel>
      <div style={{
        marginTop: 8, background: "var(--surface-2)", border: "1px solid var(--border)",
        borderRadius: "var(--radius-card)", overflow: "hidden", boxShadow: "var(--shadow-card)",
      }}>{children}</div>
    </section>
  );
}

function IconBadge({ children }: { children: ReactNode }) {
  return (
    <span aria-hidden style={{
      width: 38, height: 38, borderRadius: 12, background: "var(--bg-accent)",
      display: "inline-flex", alignItems: "center", justifyContent: "center", flexShrink: 0,
    }}>{children}</span>
  );
}

function Chip({ tone, children }: { tone: "success" | "gold" | "coral" | "muted"; children: ReactNode }) {
  const styles: Record<string, CSSProperties> = {
    success: { background: "var(--bg-success)", color: "var(--text-success)" },
    gold: { background: "var(--bg-accent)", color: "var(--gold-text)" },
    coral: { background: "var(--surface-1)", color: "var(--coral-text)" },
    muted: { background: "var(--surface-1)", color: "var(--text-muted)" },
  };
  return (
    <span style={{
      ...styles[tone], fontSize: 11, fontWeight: 700, borderRadius: 100, padding: "4px 9px",
      whiteSpace: "nowrap", flexShrink: 0, minHeight: 22,
      display: "inline-flex", alignItems: "center", gap: 4,
    }}>{children}</span>
  );
}

function ChipSkeleton() {
  return <span className="skeleton" style={{ width: 72, height: 22, borderRadius: 100, flexShrink: 0 }} aria-hidden />;
}

function MenuRow({ icon, label, subtitle, subtitleNode, chip, chevron, first, onClick }: {
  icon: ReactNode; label: string; subtitle?: string; subtitleNode?: ReactNode;
  chip?: ReactNode; chevron: ReactNode; first?: boolean; onClick?: () => void;
}) {
  return (
    <button onClick={onClick} style={{
      width: "100%", display: "flex", alignItems: "center", gap: 12,
      background: "transparent", border: "none",
      borderTop: first ? "none" : "1px solid var(--border)",
      padding: "12px 14px", minHeight: 60, textAlign: "start",
    }}>
      <IconBadge>{icon}</IconBadge>
      <span style={{ flex: 1, minWidth: 0 }}>
        <span style={{ display: "block", fontSize: 14, fontWeight: 600, color: "var(--text-1)" }}>{label}</span>
        {(subtitleNode ?? subtitle) && (
          <span style={{ display: "block", fontSize: 12, color: "var(--text-muted)", marginTop: 1, lineHeight: 1.45 }}>
            {subtitleNode ?? subtitle}
          </span>
        )}
      </span>
      {chip}
      {chevron}
    </button>
  );
}

function LimitsSection() {
  const { strings, language } = useLanguage();
  const [limits, setLimits] = useState<LimitsPayload | null>(null);
  const [depositInput, setDepositInput] = useState("");
  const [spendInput, setSpendInput] = useState("");
  const [loadError, setLoadError] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoadError(false);
    apiFetch("/api/me/limits")
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = normalizeLimits(await res.json().catch(() => null));
        if (cancelled) return;
        setLimits(data);
        setDepositInput(shownLimit(data.pendingDeposit, data.dailyDepositLimitUsd));
        setSpendInput(shownLimit(data.pendingSpend, data.dailyTicketSpendLimitUsd));
      })
      .catch(() => {
        if (!cancelled) setLoadError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [nonce]);

  function parseLimit(raw: string): number | null | undefined {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    return Number.isFinite(n) && n > 0 ? n : undefined;
  }

  async function save(deposit: number | null, spend: number | null) {
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      const res = await apiFetch("/api/me/limits", {
        method: "PUT",
        body: { dailyDepositLimitUsd: deposit, dailyTicketSpendLimitUsd: spend },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = normalizeLimits(await res.json().catch(() => null));
      setLimits(data);
      setDepositInput(shownLimit(data.pendingDeposit, data.dailyDepositLimitUsd));
      setSpendInput(shownLimit(data.pendingSpend, data.dailyTicketSpendLimitUsd));
      haptic("success");
      setSaved(true);
    } catch {
      setError(strings.settings.limitsSaveError);
    } finally {
      setSaving(false);
    }
  }

  function handleSave() {
    const deposit = parseLimit(depositInput);
    const spend = parseLimit(spendInput);
    if (deposit === undefined || spend === undefined) {
      setError(strings.settings.limitInvalid);
      return;
    }
    void save(deposit, spend);
  }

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

  return (
    <section aria-label={strings.settings.spendingLimits}>
      <p style={{ fontSize: 12, color: "var(--text-muted)", margin: "4px 0 0", lineHeight: 1.5 }}>
        {strings.settings.limitsBody}
      </p>
      {loadError ? (
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 10 }}>
          <span style={{ fontSize: 13, color: "var(--coral-text)", flex: 1 }}>
            {strings.settings.limitsLoadError}
          </span>
          <button className="btn-ghost" style={{ minHeight: 44 }} onClick={() => setNonce((n) => n + 1)}>
            {strings.common.retry}
          </button>
        </div>
      ) : !limits ? (
        <div className="skeleton" style={{ height: 120, marginTop: 10 }} role="status" />
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 14, marginTop: 10 }}>
          <LimitField
            id="daily-deposit-limit"
            label={strings.settings.dailyDepositLimit}
            value={depositInput}
            placeholder={strings.settings.limitPlaceholder}
            onChange={setDepositInput}
            used={limits.depositUsedTodayUsd}
            limit={limits.dailyDepositLimitUsd}
            pending={limits.pendingDeposit}
            remaining={limits.depositRemainingTodayUsd}
            inputStyle={inputStyle}
          />
          <LimitField
            id="daily-spend-limit"
            label={strings.settings.dailyTicketSpendLimit}
            value={spendInput}
            placeholder={strings.settings.limitPlaceholder}
            onChange={setSpendInput}
            used={limits.ticketSpendUsedTodayUsd}
            limit={limits.dailyTicketSpendLimitUsd}
            pending={limits.pendingSpend}
            remaining={limits.ticketSpendRemainingTodayUsd}
            inputStyle={inputStyle}
          />
          {limits.resetsAt != null && (
            <p style={{ fontSize: 12, color: "var(--text-muted)", margin: 0 }}>
              {strings.settings.resetsWord}:{" "}
              <Num>
                {new Date(
                  typeof limits.resetsAt === "number"
                    ? limits.resetsAt < 1e11
                      ? limits.resetsAt * 1000
                      : limits.resetsAt
                    : Date.parse(limits.resetsAt),
                ).toLocaleString(LANGUAGES[language].locale)}
              </Num>
            </p>
          )}
          {error && (
            <p role="alert" style={{ fontSize: 13, color: "var(--coral-text)", margin: 0 }}>
              {error}
            </p>
          )}
          {saved && (
            <p role="status" style={{ fontSize: 13, color: "var(--teal-text)", margin: 0, fontWeight: 600 }}>
              {strings.settings.limitsSaved}
            </p>
          )}
          <div style={{ display: "flex", gap: 10 }}>
            <button
              className="btn-gold"
              onClick={handleSave}
              disabled={saving}
              style={{ flex: 1, minHeight: 48 }}
            >
              {strings.settings.saveLimits}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

// The input shows a queued value, so saving the other field doesn't cancel it.
function shownLimit(pending: PendingLimit | null | undefined, current: number | null): string {
  return (pending ? pending.valueUsd : current)?.toString() ?? "";
}

// "" means no limit.
const QUICK_LIMITS = ["5", "20", ""];

function LimitField({
  id,
  label,
  value,
  placeholder,
  onChange,
  used,
  limit,
  pending,
  remaining,
  inputStyle,
}: {
  id: string;
  label: string;
  value: string;
  placeholder: string;
  onChange: (v: string) => void;
  used: number;
  limit: number | null;
  pending?: PendingLimit | null;
  remaining: number | null;
  inputStyle: CSSProperties;
}) {
  const { strings, language } = useLanguage();
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <label htmlFor={id} style={{ fontSize: 12, color: "var(--text-secondary)" }}>
        {label}
      </label>
      <div style={{ display: "flex", gap: 8 }}>
        {QUICK_LIMITS.map((q) => (
          <button key={q} type="button" className={value === q ? "btn-gold" : "btn-ghost"} aria-pressed={value === q}
            style={{ flex: 1, minHeight: 44 }} onClick={() => { haptic("select"); onChange(q); }}>
            {q ? <Num>${q}</Num> : strings.settings.noLimitWord}
          </button>
        ))}
      </div>
      <input
        id={id}
        type="number"
        min="0"
        step="0.01"
        inputMode="decimal"
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        style={inputStyle}
      />
      {pending && (
        <span role="status" style={{ fontSize: 12, color: "var(--gold-text)" }}>
          {strings.settings.fromWord}{" "}
          <Num>{new Date(pending.effectiveAt).toLocaleString(LANGUAGES[language].locale)}</Num>
          {": "}
          {pending.valueUsd == null ? strings.settings.noLimitWord : <Num>${pending.valueUsd.toFixed(2)}</Num>}
        </span>
      )}
      {limit != null ? (
        <>
          <div
            role="progressbar"
            aria-valuenow={Math.round(usagePct(used, limit))}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label={label}
            style={{
              height: 8,
              borderRadius: 100,
              background: "var(--surface-1)",
              border: "1px solid var(--border)",
              overflow: "hidden",
            }}
          >
            <div
              style={{
                width: `${usagePct(used, limit)}%`,
                height: "100%",
                background: "var(--gradient-gold)",
              }}
            />
          </div>
          <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
            {strings.settings.usedTodayWord}: <Num>${used.toFixed(2)}</Num> ·{" "}
            {strings.settings.remainingTodayWord}:{" "}
            <Num>${(remaining ?? Math.max(0, limit - used)).toFixed(2)}</Num>
          </span>
        </>
      ) : (
        <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
          {strings.settings.noLimitWord} · {strings.settings.usedTodayWord}:{" "}
          <Num>${used.toFixed(2)}</Num>
        </span>
      )}
    </div>
  );
}

function SectionLabel({ children }: { children: string }) {
  const style: CSSProperties = { fontSize: 13, color: "var(--text-secondary)", margin: 0 };
  return <p style={style}>{children}</p>;
}

function LanguagePillButton({
  active,
  onClick,
  label,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
}) {
  return (
    <button
      onClick={onClick}
      style={{
        flex: 1,
        padding: "10px 0",
        fontSize: 14,
        fontWeight: 500,
        border: "none",
        background: active ? "var(--accent)" : "var(--surface-1)",
        color: active ? "#fff" : "var(--text-secondary)",
        transition: "background 0.15s ease, color 0.15s ease",
      }}
    >
      {label}
    </button>
  );
}

