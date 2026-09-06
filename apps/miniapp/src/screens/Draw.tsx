// Screen 3 — Draw / winner reveal. Wired to real GET /api/items/:itemId/draw.
//
// Per design.md, only the reveal state (a completed draw with a winner) is designed -- the live
// spin/countdown state is still TBD since motion can't be mocked statically. This screen therefore
// only fully renders `status === "completed"`. For `pending` (item sold out but draw not yet
// executed by the queue consumer) and `rerolled` (see plan.md Trust & Fairness -- reroll path),
// there is no designed UI here; those show a plain status line rather than fabricating a reveal
// that hasn't happened, or silently reusing the win-reveal layout for a state it wasn't designed
// for. `rerolled` overlaps conceptually with Outcome.tsx's reroll variant, but Outcome currently
// takes hardcoded dev-preview props rather than fetching this endpoint -- reconciling the two is
// left as a follow-up, not assumed here.
import { useEffect, useState } from "react";
import { useLanguage, Ltr, Num } from "@/lib/i18n";
import { apiFetch } from "@/lib/api";

interface DrawProps {
  itemId: string;
  onBack?: () => void;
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
}

function winnerLabel(d: DrawData): string {
  if (d.winnerUsername) return `@${d.winnerUsername}`;
  if (d.winnerFirstName) return d.winnerFirstName;
  if (d.winnerUserId) return `#${d.winnerUserId}`;
  return "";
}

export function Draw({ itemId, onBack }: DrawProps) {
  const { strings } = useLanguage();
  const [data, setData] = useState<DrawData | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState(false);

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
        if (!cancelled) setData(json);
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
  }, [itemId]);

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
    // pending or rerolled -- no reveal UI designed for these yet (see file header comment).
    return (
      <CenteredMessage
        onBack={onBack}
        backLabel={strings.draw.backToFeed}
        message={data.status === "pending" ? strings.draw.pending : strings.draw.rerolledShort}
      />
    );
  }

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
        <Ltr>{winnerLabel(data)}</Ltr> {strings.draw.wonSuffix}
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
      </div>

      <button style={{ background: "none", border: "none", color: "var(--text-secondary)", fontSize: 13 }}>
        {strings.draw.verify}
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
