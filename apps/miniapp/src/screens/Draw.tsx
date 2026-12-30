// Screen 3 — Draw / winner reveal. Wired to real GET /api/items/:itemId/draw.
//
// Per design.md, only the reveal state (a completed draw with a winner) is designed -- the live
// spin/countdown state is still TBD since motion can't be mocked statically. This screen therefore
// only fully renders `status === "completed"`. For `pending` (item sold out but draw not yet
// executed by the queue consumer) there is no designed UI, so it shows a plain status line rather
// than fabricating a reveal that hasn't happened.
//
// `rerolled` is handled differently: Outcome.tsx's reroll variant is the CANONICAL screen for a
// rerolled item (it carries the odds-narrowing context -- original vs. new odds -- which matters
// more for a reroll than a bare winning-ticket reveal, and a refunded item never even gets a
// `draws` row to hang a Draw-screen reveal off in the first place). So instead of rendering its
// own status line for `rerolled`, this screen calls `onRerolled` once and lets the caller (see
// App.tsx) redirect to Outcome -- this keeps a single source of truth for "what happened to this
// item" rather than two screens telling different halves of the same story.
import { useCallback, useEffect, useRef, useState } from "react";
import { useLanguage, Ltr, Num } from "@/lib/i18n";
import { apiFetch } from "@/lib/api";
import { getTelegramUser, haptic } from "@/lib/telegram";
import { mapDrawState, maskedWinnerLabel } from "@/lib/drawReveal";

interface DrawProps {
  itemId: string;
  onBack?: () => void;
  // Called once, as soon as a `rerolled` status is fetched, so the caller can redirect to
  // Outcome.tsx (the canonical screen for that status -- see file header comment). Not called for
  // `pending`/`completed`/`error`/`notFound`, which this screen still renders itself.
  onRerolled?: (itemId: string) => void;
  // Real trigger -- only offered when the CURRENT Telegram user is the winner (see isMyWin below).
  // Caller (see App.tsx) routes to ShareCard's win variant with this item's real title. totalTickets
  // stands in for ShareCard's required oddsDenominator prop, which the win variant never actually
  // renders (confirmed in ShareCard.tsx's isWin branch) -- so this is unused there, just satisfies
  // the prop's type.
  onShareWin?: (data: { itemTitle: string; totalTickets: number }) => void;
}

interface DrawData {
  // pending/drawing/sold_out = draw not settled yet; refunded explains the refund.
  status: string;
  itemTitle: string;
  totalTickets: number;
  winningTicketNumber: number | null;
  winnerUserId: string | null;
  winnerUsername: string | null;
  winnerFirstName: string | null;
  seed?: string;
  seedHash?: string;
  // jsonb on the backend, so it arrives as an object -- never render it directly as a React child.
  transcript?: Record<string, unknown>;
}

export function Draw({ itemId, onBack, onRerolled, onShareWin }: DrawProps) {
  const { strings } = useLanguage();
  const [data, setData] = useState<DrawData | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState(false);
  const [showVerify, setShowVerify] = useState(false);
  const [replayKey, setReplayKey] = useState(0);
  const hapticFiredRef = useRef(false);

  const load = useCallback(async (initial: boolean) => {
    if (initial) {
      setLoading(true);
      setNotFound(false);
      setError(false);
    }
    try {
      const res = await apiFetch(`/api/items/${itemId}/draw`, initial ? undefined : { cacheTtlMs: 0 });
      if (res.status === 404) {
        if (initial) setNotFound(true);
        return;
      }
      if (!res.ok) throw new Error(`draw fetch failed: ${res.status}`);
      const json = (await res.json()) as DrawData;
      if (mapDrawState(json) === "rerolled" && onRerolled) {
        onRerolled(itemId);
        return;
      }
      setData(json);
    } catch {
      if (initial) setError(true);
    } finally {
      if (initial) setLoading(false);
    }
  }, [itemId, onRerolled]);

  useEffect(() => {
    void load(true);
  }, [load]);

  const state = data ? mapDrawState(data) : null;
  // Live draw: poll while unsettled so the reveal lands without a manual refresh.
  // Refresh mid-reveal simply re-fetches the persisted outcome (final state).
  useEffect(() => {
    if (state !== "drawing") return;
    const id = setInterval(() => {
      if (document.visibilityState === "visible") void load(false);
    }, 5000);
    return () => clearInterval(id);
  }, [state, load]);

  useEffect(() => {
    if (state === "reveal" && !hapticFiredRef.current) {
      hapticFiredRef.current = true;
      haptic("success");
    }
  }, [state]);

  if (loading) {
    return <CenteredMessage onBack={onBack} backLabel={strings.draw.backToFeed} message={strings.draw.loading} />;
  }
  if (notFound) {
    return <CenteredMessage onBack={onBack} backLabel={strings.draw.backToFeed} message={strings.draw.notFound} />;
  }
  if (error || !data) {
    return <CenteredMessage onBack={onBack} backLabel={strings.draw.backToFeed} message={strings.draw.loadError} />;
  }
  if (state === "refunded") {
    return (
      <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 16, padding: "24px 0" }}>
        <p style={{ fontSize: 13, color: "var(--text-secondary)", margin: 0 }}>{data.itemTitle}</p>
        <p style={{ fontSize: 20, fontWeight: 600, margin: 0 }}>{strings.draw.refunded}</p>
        <p style={{ fontSize: 14, color: "var(--text-secondary)", margin: 0, textAlign: "center", lineHeight: 1.6 }}>
          {strings.draw.refundedBody}
        </p>
        <button onClick={onBack} style={primaryBtn}>{strings.draw.backToFeed}</button>
      </div>
    );
  }
  if (state !== "reveal") {
    // drawing (pending/drawing/sold_out early draw): spinner, no fake winner.
    // rerolled without an onRerolled caller also lands here as a safe default.
    const soldOut = data.status === "sold_out";
    return (
      <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 16, padding: "48px 0" }} role="status">
        <div className="draw-spinner" aria-hidden="true" />
        <p style={{ fontSize: 13, color: "var(--text-secondary)", margin: 0 }}>{data.itemTitle}</p>
        <p style={{ fontSize: 18, fontWeight: 600, margin: 0 }}>
          {state === "rerolled" ? strings.draw.rerolledShort : soldOut ? strings.draw.soldOutEarly : strings.draw.drawing}
        </p>
        <p style={{ fontSize: 14, color: "var(--text-secondary)", margin: 0, textAlign: "center", lineHeight: 1.6 }}>
          {strings.draw.drawingBody}
        </p>
        <button onClick={onBack} style={secondaryBtn}>{strings.draw.backToFeed}</button>
      </div>
    );
  }

  // Confirmed via telegram.ts: winner_user_id comes back as a string from postgres.js (bigint), so
  // the current Telegram user's numeric id needs String()-ing before comparing.
  const telegramUser = getTelegramUser();
  const isMyWin = data.winnerUserId != null && telegramUser != null && String(telegramUser.id) === data.winnerUserId;

  return (
    <div key={replayKey} className="draw-reveal fold-in" style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 16, padding: "24px 0" }}>
      <ConfettiLite />
      <div
        style={{
          width: 72,
          height: 72,
          borderRadius: "50%",
          background: "var(--bg-success)",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontSize: 32,
          color: "var(--text-success)",
        }}
      >
        ✓
      </div>

      <p style={{ fontSize: 13, color: "var(--text-secondary)", margin: 0 }}>{data.itemTitle}</p>
      <p style={{ fontSize: 20, fontWeight: 500, margin: 0 }}>
        {isMyWin ? strings.draw.youWon : <><Ltr>{maskedWinnerLabel(data, strings.draw.anonymousWinner)}</Ltr> {strings.draw.wonSuffix}</>}
      </p>

      <div
        style={{
          width: "100%",
          background: "var(--surface-1)",
          borderRadius: "var(--radius-sm)",
          padding: 12,
          display: "flex",
          flexDirection: "column",
          gap: 6,
        }}
      >
        <FactRow
          label={strings.draw.winningTicket}
          value={<Num>{data.winningTicketNumber}</Num>}
        />
        <FactRow
          label={strings.draw.totalTickets}
          value={<Num>{data.totalTickets}</Num>}
        />
        {data.seed && (
          <FactRow
            label={strings.draw.drawSeed}
            value={<Ltr mono>{data.seed}</Ltr>}
            mono
          />
        )}
        {data.seedHash && (
          <FactRow label={strings.draw.seedHash} value={<Ltr mono>{data.seedHash}</Ltr>} mono />
        )}
      </div>

      <button
        onClick={() => setShowVerify((v) => !v)}
        style={{ background: "none", border: "none", color: "var(--text-secondary)", fontSize: 13, cursor: "pointer" }}
      >
        {strings.draw.verify}
      </button>
      {showVerify && (
        <p style={{ fontSize: 12, color: "var(--text-secondary)", margin: 0, textAlign: "center", lineHeight: 1.5 }}>
          {strings.draw.verifyBody}
          {data.seed ? (
            <>
              {" "}
              {strings.draw.drawSeed}: <Ltr mono>{data.seed}</Ltr>
            </>
          ) : null}
        </p>
      )}
      {showVerify && data.transcript && (
        <div style={{ width: "100%" }}>
          <p style={{ fontSize: 12, color: "var(--text-secondary)", margin: "0 0 4px" }}>{strings.draw.transcript}</p>
          <pre
            dir="ltr"
            style={{
              margin: 0,
              padding: 12,
              background: "var(--surface-1)",
              borderRadius: "var(--radius-sm)",
              fontFamily: "var(--font-mono)",
              fontSize: 11,
              textAlign: "left",
              whiteSpace: "pre-wrap",
              wordBreak: "break-all",
            }}
          >
            {JSON.stringify(data.transcript)}
          </pre>
        </div>
      )}

      {isMyWin && onShareWin && (
        <button
          onClick={() => onShareWin({ itemTitle: data.itemTitle, totalTickets: data.totalTickets })}
          style={{
            width: "100%",
            background: "var(--surface-1)",
            color: "var(--text-1)",
            border: "1px solid var(--hairline)",
            borderRadius: "var(--radius-sm)",
            padding: "14px 0",
            fontSize: 15,
            fontWeight: 600,
          }}
        >
          {strings.draw.shareWin}
        </button>
      )}

      <button
        onClick={() => { haptic("tap"); setReplayKey((k) => k + 1); }}
        style={secondaryBtn}
      >
        {strings.draw.replayReveal}
      </button>

      <button
        onClick={onBack}
        style={{
          width: "100%",
          background: "var(--accent)",
          color: "var(--void)",
          border: "none",
          borderRadius: "var(--radius-sm)",
          padding: "14px 0",
          fontSize: 15,
          fontWeight: 500,
        }}
      >
        {strings.draw.backToFeed}
      </button>
    </div>
  );
}

function CenteredMessage({
  message,
  onBack,
  backLabel,
}: {
  message: string;
  onBack?: () => void;
  backLabel: string;
}) {
  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 16, padding: "48px 0" }}>
      <p style={{ fontSize: 14, color: "var(--text-secondary)", margin: 0, textAlign: "center" }}>{message}</p>
      <button
        onClick={onBack}
        style={{
          background: "none",
          border: "1px solid var(--hairline)",
          borderRadius: "var(--radius-sm)",
          padding: "10px 20px",
          fontSize: 14,
          color: "var(--text-1)",
          cursor: "pointer",
        }}
      >
        {backLabel}
      </button>
    </div>
  );
}

function FactRow({ label, value, mono }: { label: string; value: React.ReactNode; mono?: boolean }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }}>
      <span style={{ color: "var(--text-secondary)" }}>{label}</span>
      <span style={{ fontFamily: mono ? "var(--font-mono)" : undefined }}>{value}</span>
    </div>
  );
}

const primaryBtn: React.CSSProperties = {
  width: "100%", background: "var(--accent)", color: "var(--void)", border: "none",
  borderRadius: "var(--radius-sm)", padding: "14px 0", fontSize: 15, fontWeight: 500, cursor: "pointer",
};
const secondaryBtn: React.CSSProperties = {
  background: "none", border: "1px solid var(--hairline)", borderRadius: "var(--radius-sm)",
  padding: "10px 20px", fontSize: 14, color: "var(--text-1)", cursor: "pointer",
};

/** Confetti-lite: deterministic paper pieces, always animated (Joe rule). */
function ConfettiLite() {
  const colors = ["var(--gold)", "var(--coral)", "var(--teal)", "var(--violet-text)"];
  return (
    <div className="confetti-lite" aria-hidden="true">
      {Array.from({ length: 24 }, (_, i) => (
        <span
          key={i}
          style={{
            left: `${(i * 41) % 100}%`,
            background: colors[i % colors.length],
            animationDelay: `${(i % 8) * 0.09}s`,
            transform: `rotate(${(i * 37) % 180}deg)`,
          }}
        />
      ))}
    </div>
  );
}
