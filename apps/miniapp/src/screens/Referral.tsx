// Screen 5 — Referral. See design.md pattern notes: referral link card (monospace, text-accent,
// centered) with a share CTA below; two stat mini-cards (referred/earned) matching the item-detail
// stat-pair pattern; a SEGMENTED progress bar showing the real active-vs-joined-only split of
// referred users (dot-legend underneath); referred users list reusing the wallet
// transaction-history row-list pattern with avatar-initial circles.
//
// Wired to real GET /api/referral (referralLink, referredCount, earnedUsd, referredUsers).
//
// IMPORTANT: there is no tier system anywhere in the backend (no tier table/thresholds). An
// earlier version of this screen had a fabricated "invite N more verified friends for the next
// tier" progress bar against a hardcoded TIER_TARGET=20 — that number didn't come from anywhere
// real. Removed. The segmented bar below shows the real proportion of referredUsers who have
// ever topped up (`hasActivity`, a real DB-derived proxy — see referral.ts's route comment) vs
// those who only joined — a real breakdown of real data, not a target/threshold that doesn't
// exist yet. If a real tiered-rewards mechanism gets built later, this is the place to add it.
import { useEffect, useState } from "react";
import { IconCopy, IconShare } from "@tabler/icons-react";
import { ErrorState } from "@/components/ui";
import { haptic } from "@/lib/telegram";
import { useLanguage, Ltr, Num } from "@/lib/i18n";
import { apiFetch } from "@/lib/api";
import { normalizeReferral, type ReferralPayload } from "@/lib/contracts";

interface ReferralProps {
  onBack?: () => void;
}

type ReferredUser = ReferralPayload["referredUsers"][number];
type ReferralData = ReferralPayload;

function displayLabel(u: ReferredUser, anonymous: string): string {
  if (u.username) return `@${u.username}`;
  if (u.firstName) return u.firstName;
  // Never expose a raw Telegram id (audit).
  return anonymous;
}

function initialFor(u: ReferredUser): string {
  const source = u.username ?? u.firstName ?? "?";
  return source.charAt(0).toUpperCase();
}

let referralCache: ReferralData | null = null;

export function Referral({ onBack }: ReferralProps) {
  const { strings, dir } = useLanguage();
  const [copied, setCopied] = useState(false);
  const [data, setData] = useState<ReferralData | null>(referralCache);
  const [loading, setLoading] = useState(!referralCache);
  const [error, setError] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    if (!referralCache) setLoading(true);
    setError(false);
    apiFetch("/api/referral")
      .then((res) => {
        if (!res.ok) throw new Error(`referral fetch failed: ${res.status}`);
        return res.json().then(normalizeReferral);
      })
      .then((json) => {
        if (!cancelled) { referralCache = json; setData(json); }
      })
      .catch(() => {
        if (!cancelled) setError(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  async function handleCopy() {
    if (!data) return;
    try {
      await navigator.clipboard.writeText(data.referralLink);
      haptic("success");
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard blocked: the visible link is still selectable by hand.
    }
  }

  async function handleShare() {
    if (!data) return;
    haptic("tap");
    try {
      if (navigator.share) {
        await navigator.share({ url: data.referralLink });
        return;
      }
    } catch {
      return; // share sheet dismissed
    }
    // Telegram-native share sheet fallback.
    window.open(
      `https://t.me/share/url?url=${encodeURIComponent(data.referralLink)}`,
      "_blank",
      "noopener,noreferrer",
    );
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

      {loading && (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }} role="status" aria-label={strings.referral.loading}>
          <div className="skeleton" style={{ height: 150, borderRadius: "var(--radius-card)" }} />
          <div className="skeleton" style={{ height: 76, borderRadius: "var(--radius-card)" }} />
        </div>
      )}
      {!loading && error && <ErrorState message={strings.referral.loadError} onRetry={() => setReloadKey((k) => k + 1)} />}

      {!loading && !error && data && (
        <>
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              gap: 10,
              background: "var(--gradient-hero)",
              border: "1px solid var(--hairline)",
              borderRadius: "var(--radius-card)",
              padding: 20,
              boxShadow: "var(--shadow-card)",
              textAlign: "center",
            }}
          >
            <span style={{ fontSize: 12, color: "var(--text-2)" }}>{strings.referral.linkCaption}{data.referralCode ? <> · <Ltr>{data.referralCode}</Ltr></> : null}</span>
            <span style={{ fontFamily: "var(--font-mono, monospace)", fontSize: 14, color: "var(--gold)" }}>
              <Ltr>{data.referralLink}</Ltr>
            </span>
            <div style={{ display: "flex", gap: 8, marginTop: 4, flexWrap: "wrap", justifyContent: "center" }}>
              <button className="btn-gold" onClick={handleShare} style={{ display: "flex", alignItems: "center", gap: 6, padding: "0 20px", fontSize: 14 }}>
                <IconShare size={16} stroke={1.75} /> {strings.draw.shareWin}
              </button>
              <button className="btn-ghost" onClick={handleCopy} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 14 }}>
                <IconCopy size={16} stroke={1.75} /> {copied ? strings.referral.copied : strings.referral.share}
              </button>
            </div>
          </div>

          <div style={{ display: "flex", gap: 12 }}>
            <StatCard label={strings.referral.referredLabel} value={<Num>{data.referredCount}</Num>} />
            <StatCard label={strings.referral.freeTicketsLabel} value={<Num>{data.freeTickets}</Num>} />
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 13, color: "var(--text-2)" }}>
            <span>{strings.referral.rewardRule}</span>
            <span>
              {strings.referral.progressLabel}: <Ltr><Num>{`${data.qualifiedFriends % data.friendsPerFreeTicket}/${data.friendsPerFreeTicket}`}</Num></Ltr>
            </span>
          </div>

          {data.referredUsers.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {(() => {
                const total = data.referredUsers.length;
                const active = data.referredUsers.filter((u) => u.hasActivity).length;
                const activePct = Math.round((active / total) * 100);
                const joinedOnlyPct = 100 - activePct;
                return (
                  <>
                    <div style={{ height: 8, borderRadius: 4, background: "var(--surface-1)", overflow: "hidden", display: "flex" }}>
                      <div style={{ width: `${activePct}%`, height: "100%", background: "var(--gold)" }} />
                      <div style={{ width: `${joinedOnlyPct}%`, height: "100%", background: "var(--bg-accent)" }} />
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 16, fontSize: 12, color: "var(--text-2)" }}>
                      <LegendDot color="var(--gold)" label={strings.referral.activeLegend} count={active} />
                      <LegendDot color="var(--bg-accent)" label={strings.referral.joinedOnlyLegend} count={total - active} />
                    </div>
                  </>
                );
              })()}
            </div>
          )}

          <div>
            <p style={{ fontSize: 13, color: "var(--text-2)", marginBottom: 8 }}>{strings.referral.referredUsersTitle}</p>
            {data.referredUsers.length === 0 ? (
              <p style={{ fontSize: 13, color: "var(--text-2)" }}>{strings.referral.noReferrals}</p>
            ) : (
              <div style={{ border: "1px solid var(--hairline)", borderRadius: "var(--radius-sm)", overflow: "hidden" }}>
                {data.referredUsers.map((u, i) => (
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
                      {initialFor(u)}
                    </div>
                    <span style={{ fontSize: 14, color: "var(--text-1)" }}><Ltr>{displayLabel(u, strings.referral.anonymous)}</Ltr></span>
                    <span style={{ fontSize: 12, color: "var(--text-2)", marginInlineStart: "auto" }}>
                      {u.hasActivity ? strings.referral.toppedUpWord : strings.referral.joinedWord}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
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
