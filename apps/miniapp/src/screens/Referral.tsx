// Screen 5 — Referral. See design.md pattern notes: referral link card (monospace, text-accent,
// centered) with a share CTA below; two stat mini-cards (referred/earned) matching the item-detail
// stat-pair pattern; a SEGMENTED tier progress bar (solid accent = verified referrals that count
// toward the tier, lighter accent tint = started-but-unconverted) with a dot-legend underneath;
// referred users list reusing the wallet transaction-history row-list pattern with avatar-initial
// circles. Scaffold: mock data, share/copy are stubs (no real Telegram share-sheet call yet).
import { useState } from "react";
import { IconShare } from "@tabler/icons-react";
import { useLanguage, Ltr, Num } from "@/lib/i18n";

interface ReferralProps {
  onBack?: () => void;
}

const MOCK_LINK = "t.me/rafflebot?start=ref_8f2a1c";

const MOCK_STATS = { referred: 14, earnedUsd: 32.5 };

// Tier target: 20 verified referrals for next tier.
const TIER_TARGET = 20;
const MOCK_VERIFIED = 9;
const MOCK_PENDING = 5; // started but not yet verified/converted

const MOCK_REFERRED_USERS = [
  { id: "u1", handle: "@sara_m", initial: "S", activity: "toppedUp" as const },
  { id: "u2", handle: "@rezakh", initial: "R", activity: "joined" as const },
  { id: "u3", handle: "@niloofar_a", initial: "N", activity: "toppedUp" as const },
];

export function Referral({ onBack }: ReferralProps) {
  const { strings, dir } = useLanguage();
  const [copied, setCopied] = useState(false);

  const verifiedPct = Math.min(100, Math.round((MOCK_VERIFIED / TIER_TARGET) * 100));
  const pendingPct = Math.min(100 - verifiedPct, Math.round((MOCK_PENDING / TIER_TARGET) * 100));
  const remaining = Math.max(0, TIER_TARGET - MOCK_VERIFIED);

  function handleShare() {
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20, paddingTop: 16 }}>
      <button
        onClick={onBack}
        style={{ background: "none", border: "none", color: "var(--text-2)", fontSize: 13, cursor: "pointer", padding: 0, textAlign: "start", width: "fit-content" }}
      >
        {dir === "rtl" ? "→" : "←"} {strings.referral.back}
      </button>

      <h2 style={{ fontFamily: "var(--font-heading)", fontSize: 20, fontWeight: 700, color: "var(--text-1)", margin: 0 }}>
        {strings.referral.title}
      </h2>

      <div
        style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: 10,
          background: "var(--card)",
          border: "1px solid var(--hairline)",
          borderRadius: "var(--radius-card)",
          padding: 20,
          textAlign: "center",
        }}
      >
        <span style={{ fontSize: 12, color: "var(--text-2)" }}>{strings.referral.linkCaption}</span>
        <span style={{ fontFamily: "var(--font-mono, monospace)", fontSize: 14, color: "var(--gold)" }}>
          <Ltr>{MOCK_LINK}</Ltr>
        </span>
        <button
          onClick={handleShare}
          style={{
            marginTop: 4,
            display: "flex",
            alignItems: "center",
            gap: 6,
            background: "var(--gold)",
            color: "var(--void)",
            border: "none",
            borderRadius: "var(--radius-sm)",
            padding: "10px 20px",
            fontSize: 14,
            fontWeight: 600,
            cursor: "pointer",
          }}
        >
          <IconShare size={16} stroke={1.75} />
          {copied ? strings.referral.copied : strings.referral.share}
        </button>
      </div>

      <div style={{ display: "flex", gap: 12 }}>
        <StatCard label={strings.referral.referredLabel} value={<Num>{MOCK_STATS.referred}</Num>} />
        <StatCard label={strings.referral.earnedLabel} value={<Num>${MOCK_STATS.earnedUsd.toFixed(2)}</Num>} />
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <div style={{ height: 8, borderRadius: 4, background: "var(--surface-1)", overflow: "hidden", display: "flex" }}>
          <div style={{ width: `${verifiedPct}%`, height: "100%", background: "var(--gold)" }} />
          <div style={{ width: `${pendingPct}%`, height: "100%", background: "var(--bg-accent)" }} />
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 16, fontSize: 12, color: "var(--text-2)" }}>
          <LegendDot color="var(--gold)" label={strings.referral.verifiedLegend} count={MOCK_VERIFIED} />
          <LegendDot color="var(--bg-accent)" label={strings.referral.pendingLegend} count={MOCK_PENDING} />
        </div>
        <p style={{ fontSize: 12, color: "var(--text-2)", margin: 0 }}>
          {strings.referral.tierHelperPrefix} <Num>{remaining}</Num> {strings.referral.tierHelperSuffix}
        </p>
      </div>

      <div>
        <p style={{ fontSize: 13, color: "var(--text-2)", marginBottom: 8 }}>{strings.referral.referredUsersTitle}</p>
        <div style={{ border: "1px solid var(--hairline)", borderRadius: "var(--radius-sm)", overflow: "hidden" }}>
          {MOCK_REFERRED_USERS.map((u, i) => (
            <div
              key={u.id}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 10,
                padding: "12px 14px",
                borderTop: i === 0 ? "none" : "1px solid var(--hairline)",
              }}
            >
              <div
                style={{
                  width: 32,
                  height: 32,
                  borderRadius: "50%",
                  background: "var(--bg-accent)",
                  color: "var(--gold)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  fontSize: 13,
                  fontWeight: 600,
                  flexShrink: 0,
                }}
              >
                {u.initial}
              </div>
              <span style={{ fontSize: 14, color: "var(--text-1)" }}><Ltr>{u.handle}</Ltr></span>
              <span style={{ fontSize: 12, color: "var(--text-2)", marginInlineStart: "auto" }}>
                {u.activity === "joined" ? strings.referral.joinedWord : strings.referral.toppedUpWord}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function StatCard({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div
      style={{
        flex: 1,
        background: "var(--surface-1)",
        borderRadius: "var(--radius-sm)",
        padding: "12px 14px",
        display: "flex",
        flexDirection: "column",
        gap: 4,
      }}
    >
      <span style={{ fontSize: 12, color: "var(--text-2)" }}>{label}</span>
      <span style={{ fontSize: 15, fontWeight: 500, color: "var(--text-1)" }}>{value}</span>
    </div>
  );
}

function LegendDot({ color, label, count }: { color: string; label: string; count: number }) {
  return (
    <span style={{ display: "flex", alignItems: "center", gap: 5 }}>
      <span style={{ width: 8, height: 8, borderRadius: "50%", background: color, flexShrink: 0 }} />
      {label} (<Num>{count}</Num>)
    </span>
  );
}
