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
import { useEffect, useState } from "react";
import { useLanguage, Ltr, Num } from "@/lib/i18n";
import { apiFetch } from "@/lib/api";
import { getTelegramUser } from "@/lib/telegram";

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
  status: "pending" | "completed" | "rerolled";
  itemTitle: string;
  totalTickets: number;
  winningTicketNumber: number | null;
  winnerUserId: string | null;
  winnerUsername: string | null;
  winnerFirstName: string | null;
  seed?: string;
  seedHash?: string;
  transcript?: string;
}

function winnerLabel(d: DrawData, anonymous: string): string {
  if (d.winnerUsername) return `@${d.winnerUsername}`;
  if (d.winnerFirstName) return d.winnerFirstName;
  // Never display a raw Telegram id (audit).
  return anonymous;
}

export function Draw({ itemId, onBack, onRerolled, onShareWin }: DrawProps) {
  const { strings } = useLanguage();
  const [data, setData] = useState<DrawData | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState(false);
  const [showVerify, setShowVerify] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setNotFound(false);
    setError(false);
    apiFetch(`/api/items/${itemId}/draw`)
      .then(async (res) => {
        if (res.status === 404) {
          if (!cancelled) setNotFound(true);
          return;
        }
        if (!res.ok) throw new Error(`draw fetch failed: ${res.status}`);
        const json = (await res.json()) as DrawData;
        if (cancelled) return;
        if (json.status === "rerolled" && onRerolled) {
          onRerolled(itemId);
          return;
        }
        setData(json);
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
  }, [itemId, onRerolled]);

  if (loading) {
    return <CenteredMessage onBack={onBack} backLabel={strings.draw.backToFeed} message={strings.draw.loading} />;
  }
  if (notFound) {
    return <CenteredMessage onBack={onBack} backLabel={strings.draw.backToFeed} message={strings.draw.notFound} />;
  }
  if (error || !data) {
    return <CenteredMessage onBack={onBack} backLabel={strings.draw.backToFeed} message={strings.draw.loadError} />;
  }
  if (data.status !== "completed") {
    // Only `pending` reaches here now -- `rerolled` redirects via onRerolled above (or, if the
    // caller didn't pass one, falls through to this same message as a safe default rather than
    // silently rendering nothing).
    return (
      <CenteredMessage
        onBack={onBack}
        backLabel={strings.draw.backToFeed}
        message={data.status === "pending" ? strings.draw.pending : strings.draw.rerolledShort}
      />
    );
  }

  // Confirmed via telegram.ts: winner_user_id comes back as a string from postgres.js (bigint), so
  // the current Telegram user's numeric id needs String()-ing before comparing.
  const telegramUser = getTelegramUser();
  const isMyWin = data.winnerUserId != null && telegramUser != null && String(telegramUser.id) === data.winnerUserId;

  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 16, padding: "24px 0" }}>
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
        <Ltr>{winnerLabel(data, strings.draw.anonymousWinner)}</Ltr> {strings.draw.wonSuffix}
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
        {data.transcript && (
          <FactRow label={strings.draw.transcript} value={<Ltr mono>{data.transcript}</Ltr>} mono />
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
