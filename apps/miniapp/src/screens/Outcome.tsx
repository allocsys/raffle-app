// Screen 12 — Auto-refund / reroll outcome. See design.md pattern notes: same card shape and a
// gray (surface-1, not accent/success) icon-in-circle for BOTH variants — neither is a win or a
// bonus, so both stay visually flat/neutral. Refund: ti-rotate icon, headline leads with the plain
// reason, breakdown shows buyer's ticket count, refund amount (text-success), and sold-vs-needed.
// Reroll: ti-refresh icon, headline reframes as a benefit, breakdown shows buyer's ticket count,
// original odds, and new odds (text-success — the genuinely good part). Both end in a single CTA.
// Threshold rule (plan.md / design.md screen 12): reroll_threshold = ceil(100 / (1 + margin)).
//
// Wired to real GET /api/items/:itemId/outcome (previously took hardcoded dev-preview props --
// see git history). This is now the CANONICAL screen for a rerolled item, not just refunds --
// Draw.tsx's `rerolled` branch redirects here via its onRerolled callback (see Draw.tsx) instead
// of showing its own bare status line, since Outcome carries the odds-narrowing context that
// actually matters for a reroll, and a refunded item never even has a `draws` row to show on Draw
// in the first place (see outcome.ts's route comment for why the two variants need genuinely
// different backend queries).
import { useEffect, useState } from "react";
import { IconRotate, IconRefresh } from "@tabler/icons-react";
import { useLanguage, Ltr, Num, OddsText } from "@/lib/i18n";
import { apiFetch } from "@/lib/api";

export type OutcomeVariant = "refund" | "reroll";

interface OutcomeProps {
  itemId: string;
  onBack?: () => void;
}

interface RefundOutcomeData {
  variant: "refund";
  yourTickets: number;
  refundUsd: number;
  ticketsSold: number;
  ticketsNeeded: number;
}

interface RerollOutcomeData {
  variant: "reroll";
  yourTickets: number;
  originalOddsDenominator: number;
  newOddsDenominator: number;
  seed?: string;
  seedHash?: string;
  transcript?: string;
}

type OutcomeData = RefundOutcomeData | RerollOutcomeData;

export function Outcome({ itemId, onBack }: OutcomeProps) {
  const { strings } = useLanguage();
  const [data, setData] = useState<OutcomeData | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setNotFound(false);
    setError(false);
    apiFetch(`/api/items/${itemId}/outcome`)
      .then(async (res) => {
        if (res.status === 404) {
          if (!cancelled) setNotFound(true);
          return;
        }
        if (!res.ok) throw new Error(`outcome fetch failed: ${res.status}`);
        const json = (await res.json()) as OutcomeData;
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
    return <CenteredMessage onBack={onBack} backLabel={strings.outcome.backToFeed} message={strings.outcome.loading} />;
  }
  if (notFound) {
    return <CenteredMessage onBack={onBack} backLabel={strings.outcome.backToFeed} message={strings.outcome.notFound} />;
  }
  if (error || !data) {
    return <CenteredMessage onBack={onBack} backLabel={strings.outcome.backToFeed} message={strings.outcome.loadError} />;
  }

  const isRefund = data.variant === "refund";

  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 16, padding: "24px 0" }}>
      <div
        style={{
          width: 72,
          height: 72,
          borderRadius: "50%",
          background: "var(--surface-1)",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        {isRefund ? (
          <IconRotate size={32} stroke={1.5} color="var(--text-2)" />
        ) : (
          <IconRefresh size={32} stroke={1.5} color="var(--text-2)" />
        )}
      </div>

      <p style={{ fontSize: 18, fontWeight: 700, color: "var(--text-1)", margin: 0, textAlign: "center" }}>
        {isRefund ? strings.outcome.refundHeadline : strings.outcome.rerollHeadline}
      </p>
      <p style={{ fontSize: 13, color: "var(--text-2)", margin: 0, textAlign: "center" }}>
        {isRefund ? strings.outcome.refundBody : strings.outcome.rerollBody}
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
        <FactRow label={strings.outcome.yourTicketsLabel} value={<Num>{data.yourTickets}</Num>} />
        {isRefund ? (
          <>
            <FactRow
              label={strings.outcome.refundAmountLabel}
              value={<Num>+${data.refundUsd.toFixed(2)}</Num>}
              valueColor="var(--text-success)"
            />
            <FactRow
              label={strings.outcome.soldVsNeededLabel}
              value={<Num>{`${data.ticketsSold}/${data.ticketsNeeded}`}</Num>}
            />
          </>
        ) : (
          <>
            <FactRow
              label={strings.outcome.originalOddsLabel}
              value={<OddsText n={data.originalOddsDenominator} />}
            />
            <FactRow
              label={strings.outcome.newOddsLabel}
              value={<OddsText n={data.newOddsDenominator} />}
              valueColor="var(--text-success)"
            />
            {data.seed && (
              <FactRow label={strings.draw.drawSeed} value={<Ltr mono>{data.seed}</Ltr>} />
            )}
            {data.seedHash && (
              <FactRow label={strings.draw.seedHash} value={<Ltr mono>{data.seedHash}</Ltr>} />
            )}
            {data.transcript && (
              <FactRow label={strings.draw.transcript} value={<Ltr mono>{data.transcript}</Ltr>} />
            )}
          </>
        )}
      </div>

      <button
        onClick={onBack}
        style={{
          width: "100%",
          background: "var(--gold)",
          color: "var(--void)",
          border: "none",
          borderRadius: "var(--radius-sm)",
          padding: "14px 0",
          fontSize: 15,
          fontWeight: 700,
          cursor: "pointer",
        }}
      >
        {strings.outcome.backToFeed}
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
      <p style={{ fontSize: 14, color: "var(--text-2)", margin: 0, textAlign: "center" }}>{message}</p>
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

function FactRow({ label, value, valueColor }: { label: string; value: React.ReactNode; valueColor?: string }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }}>
      <span style={{ color: "var(--text-2)" }}>{label}</span>
      <span style={{ color: valueColor ?? "var(--text-1)", fontWeight: 500 }}>{value}</span>
    </div>
  );
}
