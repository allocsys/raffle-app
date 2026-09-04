// Screen 20 — Settings / profile. See design.md pattern notes: single raised surface-2 card
// holding the whole screen (short/low-density, one card reads cleaner than sectioned blocks),
// avatar-initial header matching the referral screen's avatar pattern, quiet read-only KYC status
// row, segmented pill language toggle (English / فارسی) driving `dir`/`lang` via useLanguage(),
// and a plain navigational row-list for referral/terms/support links. Deliberately does not
// duplicate wallet balance or referral stats — those stay owned by screens 4 and 5.
//
// Scaffold: KYC status is mocked ("verified"); the KYC row and referral link row now route to
// their real screens (10 and 5). Terms/support still have no destination screen and remain stubs.
// This is the first screen actually wired to useLanguage(), so it's also the first real exercise
// of the i18n system end-to-end.
import type { CSSProperties } from "react";
import {
  IconChevronRight,
  IconShieldCheck,
  IconUsers,
  IconFileText,
  IconHeadset,
} from "@tabler/icons-react";
import { useLanguage } from "@/lib/i18n";
import { getTelegramUser } from "@/lib/telegram";

// Scaffold-only KYC state; real status will come from the backend once screen 10 is fully wired
// to the mini app's actual verification data instead of this constant.
const MOCK_KYC_STATUS: "verified" | "unverified" = "verified";

interface SettingsProps {
  onOpenReferral?: () => void;
  onOpenKyc?: () => void;
}

export function Settings({ onOpenReferral, onOpenKyc }: SettingsProps) {
  const { language, strings, setLanguage } = useLanguage();
  const user = getTelegramUser();

  const displayName = [user?.first_name, user?.last_name].filter(Boolean).join(" ") || "Guest";
  const handle = user?.username ? `@${user.username}` : "—";
  const initial = displayName.charAt(0).toUpperCase();

  const kycLabel = MOCK_KYC_STATUS === "verified" ? strings.settings.verified : strings.settings.verification;
  const kycColor = MOCK_KYC_STATUS === "verified" ? "var(--text-success)" : "var(--text-muted)";

  return (
    <div
      style={{
        background: "var(--surface-2)",
        border: "1px solid var(--border)",
        borderRadius: "var(--radius-card)",
        padding: 16,
        display: "flex",
        flexDirection: "column",
        gap: 20,
      }}
    >
      {/* Header: avatar-initial circle + display name + @handle */}
      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        <div
          style={{
            width: 48,
            height: 48,
            borderRadius: "50%",
            background: "var(--accent-tint, rgba(59,130,246,0.12))",
            color: "var(--accent)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            fontSize: 18,
            fontWeight: 500,
            flexShrink: 0,
          }}
        >
          {initial}
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
          <span style={{ fontSize: 15, fontWeight: 500 }}>{displayName}</span>
          <span style={{ fontSize: 13, color: "var(--text-muted)" }}>{handle}</span>
        </div>
      </div>

      {/* KYC status: quiet read-only row, routes to screen 10 */}
      <button
        onClick={onOpenKyc}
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
            onClick={() => setLanguage("en")}
            label={strings.settings.english}
          />
          <LanguagePillButton
            active={language === "fa"}
            onClick={() => setLanguage("fa")}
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
        <LinkRow icon={<IconFileText size={18} stroke={1.75} color="var(--text-muted)" />} label={strings.settings.terms} />
        <LinkRow icon={<IconHeadset size={18} stroke={1.75} color="var(--text-muted)" />} label={strings.settings.support} />
      </div>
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
