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
} from "@tabler/icons-react";
import { useLanguage } from "@/lib/i18n";
import { getTelegramUser, haptic } from "@/lib/telegram";
import { apiFetch } from "@/lib/api";
import { normalizeKycStatus, type KycStatus } from "@/screens/Kyc";


interface SettingsProps {
  onOpenReferral?: () => void;
  onOpenKyc?: () => void;
}

export function Settings({ onOpenReferral, onOpenKyc }: SettingsProps) {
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
  const termsUrl = import.meta.env.VITE_TERMS_URL as string | undefined;
  const supportUrl = import.meta.env.VITE_SUPPORT_URL as string | undefined;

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

      {/* Links: referral program, terms, support — plain navigational row-list */}
      <div
        style={{
          border: "1px solid var(--border)",
          borderRadius: "var(--radius-sm)",
          overflow: "hidden",
        }}
      >
        <LinkRow
          icon={<IconUsers size={18} stroke={1.75} color="var(--text-muted)" />}
          label={strings.settings.referralProgram}
          onClick={onOpenReferral}
          first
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
