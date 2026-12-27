// Screen 20 — Settings / profile. See design.md pattern notes: single raised surface-2 card
// holding the whole screen (short/low-density, one card reads cleaner than sectioned blocks),
// avatar-initial header matching the referral screen's avatar pattern, quiet read-only KYC status
// row, segmented pill language toggle (English / فارسی) driving `dir`/`lang` via useLanguage(),
// and a plain navigational row-list for referral/terms/support links. Deliberately does not
// duplicate wallet balance or referral stats — those stay owned by screens 4 and 5.
//
// KYC status comes from GET /api/kyc; terms/support open VITE_TERMS_URL/VITE_SUPPORT_URL when
// configured, otherwise show an honest not-yet-available note instead of doing nothing.
// This is the first screen actually wired to useLanguage(), so it's also the first real exercise
// of the i18n system end-to-end.
import { useEffect, useState, type CSSProperties } from "react";
import {
  IconChevronRight,
  IconShieldCheck,
  IconUsers,
  IconFileText,
  IconHeadset,
  IconSpeakerphone,
  IconPlayerPlay,
} from "@tabler/icons-react";
import { useLanguage, Num } from "@/lib/i18n";
import { getTelegramUser, haptic } from "@/lib/telegram";
import { apiFetch } from "@/lib/api";
import { normalizeKycStatus, type KycStatus } from "@/screens/Kyc";
import {
  normalizeLimits,
  safeExternalUrl,
  supportLink,
  usagePct,
  type LimitsPayload,
} from "@/lib/contracts";
import { usePaymentConfig } from "@/lib/paymentConfig";


interface SettingsProps {
  onOpenReferral?: () => void;
  onOpenKyc?: () => void;
  onOpenSponsor?: () => void;
  onReplayTutorial?: () => void;
}

export function Settings({ onOpenReferral, onOpenKyc, onOpenSponsor, onReplayTutorial }: SettingsProps) {
  const { language, strings, setLanguage } = useLanguage();
  const user = getTelegramUser();
  // Real KYC status from GET /api/kyc -- never a hardcoded "verified" (audit).
  // KYC is optional and never blocks buying.
  const [kycStatus, setKycStatus] = useState<KycStatus | "loading">("loading");
  const [openInfo, setOpenInfo] = useState<"terms" | "support" | null>(null);
  useEffect(() => {
    let cancelled = false;
    apiFetch("/api/kyc")
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json().catch(() => null);
        if (!cancelled) setKycStatus(normalizeKycStatus(data).status);
      })
      .catch(() => {
        if (!cancelled) setKycStatus("unknown");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const displayName = [user?.first_name, user?.last_name].filter(Boolean).join(" ") || "Guest";
  const handle = user?.username ? `@${user.username}` : "—";
  const initial = displayName.charAt(0).toUpperCase();

  const kycLabel =
    kycStatus === "verified"
      ? strings.settings.verified
      : kycStatus === "pending"
        ? strings.settings.kycPending
        : kycStatus === "rejected"
          ? strings.settings.kycRejected
          : kycStatus === "none"
            ? `${strings.settings.kycOptional} · ${strings.settings.kycNotSubmitted}`
            : strings.settings.kycUnknown;
  const kycColor = kycStatus === "verified" ? "var(--text-success)" : "var(--text-muted)";
  const paymentConfig = usePaymentConfig();
  const termsUrl =
    safeExternalUrl(paymentConfig?.termsUrl) ??
    safeExternalUrl(import.meta.env.VITE_TERMS_URL as string | undefined);
  const supportUrl =
    supportLink(paymentConfig) ??
    safeExternalUrl(import.meta.env.VITE_SUPPORT_URL as string | undefined);

  return (
    <div
      className="screen-enter"
      style={{
        background: "var(--gradient-hero)",
        border: "1px solid var(--hairline)",
        borderRadius: "var(--radius-card)",
        padding: 18,
        boxShadow: "var(--shadow-card)",
        marginTop: 16,
        display: "flex",
        flexDirection: "column",
        gap: 20,
      }}
    >
      {/* Header: avatar-initial circle + display name + @handle */}
      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        <div
          style={{
            width: 56,
            height: 56,
            borderRadius: "50%",
            background: "var(--gradient-gold)",
            color: "#3D2C05",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            fontFamily: "var(--font-heading)", fontSize: 22,
            fontWeight: 800,
            flexShrink: 0,
          }}
        >
          {initial}
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
          <span style={{ fontFamily: "var(--font-heading)", fontSize: 17, fontWeight: 700, color: "var(--text-1)" }}>{displayName}</span>
          <span style={{ fontSize: 13, color: "var(--text-muted)" }}>{handle}</span>
        </div>
      </div>

      {/* KYC status: quiet read-only row, routes to screen 10 */}
      <button
        onClick={() => { haptic("tap"); onOpenKyc?.(); }}
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          background: "var(--surface-1)",
          border: "1px solid var(--border)",
          borderRadius: "var(--radius-sm)",
          padding: "12px 14px",
          textAlign: "start",
        }}
      >
        <span style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <IconShieldCheck size={18} stroke={1.75} color={kycColor} />
          <span style={{ fontSize: 14 }}>{strings.settings.verification}</span>
        </span>
        <span style={{ fontSize: 13, fontWeight: 500, color: kycColor }}>{kycLabel}</span>
      </button>

      {/* Language toggle: segmented pill, bg-accent fill on active side */}
      <div>
        <SectionLabel>{strings.settings.language}</SectionLabel>
        <div
          role="group"
          style={{
            marginTop: 8,
            display: "flex",
            border: "1px solid var(--border)",
            borderRadius: "var(--radius-sm)",
            overflow: "hidden",
          }}
        >
          <LanguagePillButton
            active={language === "en"}
            onClick={() => { haptic("select"); setLanguage("en"); }}
            label={strings.settings.english}
          />
          <LanguagePillButton
            active={language === "fa"}
            onClick={() => { haptic("select"); setLanguage("fa"); }}
            label={strings.settings.persian}
          />
        </div>
      </div>

      <LimitsSection />

      {/* Links: referral program, terms, support — plain navigational row-list */}
      <div
        style={{
          border: "1px solid var(--border)",
          borderRadius: "var(--radius-sm)",
          overflow: "hidden",
        }}
      >
        <LinkRow
          icon={<IconSpeakerphone size={18} stroke={1.75} color="var(--text-muted)" />}
          label={strings.sponsor.forChannels}
          onClick={onOpenSponsor}
          first
        />
        <LinkRow
          icon={<IconUsers size={18} stroke={1.75} color="var(--text-muted)" />}
          label={strings.settings.referralProgram}
          onClick={onOpenReferral}
        />
        <LinkRow
          icon={<IconPlayerPlay size={18} stroke={1.75} color="var(--text-muted)" />}
          label={strings.settings.replayTutorial}
          onClick={onReplayTutorial}
        />
        <LinkRow
          icon={<IconFileText size={18} stroke={1.75} color="var(--text-muted)" />}
          label={strings.settings.terms}
          onClick={() => {
            if (termsUrl) window.open(termsUrl, "_blank", "noopener,noreferrer");
            else setOpenInfo(openInfo === "terms" ? null : "terms");
          }}
        />
        <LinkRow
          icon={<IconHeadset size={18} stroke={1.75} color="var(--text-muted)" />}
          label={strings.settings.support}
          onClick={() => {
            if (supportUrl) window.open(supportUrl, "_blank", "noopener,noreferrer");
            else setOpenInfo(openInfo === "support" ? null : "support");
          }}
        />
      </div>
      {openInfo && (
        <p style={{ fontSize: 13, color: "var(--text-muted)", margin: 0, lineHeight: 1.5 }}>
          {openInfo === "terms" ? strings.settings.termsUnavailable : strings.settings.supportUnavailable}
        </p>
      )}
    </div>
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
        setDepositInput(data.dailyDepositLimitUsd?.toString() ?? "");
        setSpendInput(data.dailyTicketSpendLimitUsd?.toString() ?? "");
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
      setDepositInput(data.dailyDepositLimitUsd?.toString() ?? "");
      setSpendInput(data.dailyTicketSpendLimitUsd?.toString() ?? "");
      haptic("success");
      setSaved(true);
    } catch {
      setError(strings.settings.limitsLoadError);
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
    <section aria-label={strings.settings.limitsTitle}>
      <SectionLabel>{strings.settings.limitsTitle}</SectionLabel>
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
                ).toLocaleString(language === "fa" ? "fa-IR" : "en-US")}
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
            <button
              className="btn-ghost"
              onClick={() => void save(null, null)}
              disabled={saving}
              style={{ flex: 1, minHeight: 48 }}
            >
              {strings.settings.clearLimits}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

function LimitField({
  id,
  label,
  value,
  placeholder,
  onChange,
  used,
  limit,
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
  remaining: number | null;
  inputStyle: CSSProperties;
}) {
  const { strings } = useLanguage();
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <label htmlFor={id} style={{ fontSize: 12, color: "var(--text-secondary)" }}>
        {label}
      </label>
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

function LinkRow({
  icon,
  label,
  first,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  first?: boolean;
  onClick?: () => void;
}) {
  return (
    <button
      onClick={onClick}
      style={{
        width: "100%",
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        background: "var(--surface-2)",
        border: "none",
        borderTop: first ? "none" : "1px solid var(--border)",
        padding: "12px 14px",
        minHeight: 48,
        textAlign: "start",
      }}
    >
      <span style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 14 }}>
        {icon}
        {label}
      </span>
      <IconChevronRight size={18} stroke={1.75} color="var(--text-muted)" />
    </button>
  );
}
