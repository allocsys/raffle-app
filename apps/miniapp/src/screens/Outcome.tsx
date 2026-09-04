// Screen 12 — Auto-refund / reroll outcome. See design.md pattern notes: same card shape and a
// gray (surface-1, not accent/success) icon-in-circle for BOTH variants — neither is a win or a
// bonus, so both stay visually flat/neutral. Refund: ti-rotate icon, headline leads with the plain
// reason, breakdown shows buyer's ticket count, refund amount (text-success), and sold-vs-needed.
// Reroll: ti-refresh icon, headline reframes as a benefit, breakdown shows buyer's ticket count,
// original odds, and new odds (text-success — the genuinely good part). Both end in a single CTA.
// Threshold rule (plan.md / design.md screen 12): reroll_threshold = ceil(100 / (1 + margin)).
import { IconRotate, IconRefresh } from "@tabler/icons-react";
import { useLanguage, Num, OddsText } from "@/lib/i18n";

export type OutcomeVariant = "refund" | "reroll";

interface OutcomeProps {
  variant: OutcomeVariant;
  yourTickets: number;
  refundUsd?: number;
  ticketsSold?: number;
  ticketsNeeded?: number;
  originalOddsDenominator?: number;
  newOddsDenominator?: number;
  onBack?: () => void;
}

export function Outcome({
  variant,
  yourTickets,
  refundUsd,
  ticketsSold,
  ticketsNeeded,
  originalOddsDenominator,
  newOddsDenominator,
  onBack,
}: OutcomeProps) {
  const { strings } = useLanguage();
  const isRefund = variant === "refund";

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
        <FactRow label={strings.outcome.yourTicketsLabel} value={<Num>{yourTickets}</Num>} />
        {isRefund ? (
          <>
            <FactRow
              label={strings.outcome.refundAmountLabel}
              value={<Num>+${(refundUsd ?? 0).toFixed(2)}</Num>}
              valueColor="var(--text-success)"
            />
            <FactRow
              label={strings.outcome.soldVsNeededLabel}
              value={<Num>{`${ticketsSold ?? 0}/${ticketsNeeded ?? 0}`}</Num>}
            />
          </>
        ) : (
          <>
            <FactRow
              label={strings.outcome.originalOddsLabel}
              value={originalOddsDenominator != null ? <OddsText n={originalOddsDenominator} /> : "—"}
            />
            <FactRow
              label={strings.outcome.newOddsLabel}
              value={newOddsDenominator != null ? <OddsText n={newOddsDenominator} /> : "—"}
              valueColor="var(--text-success)"
            />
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

function FactRow({ label, value, valueColor }: { label: string; value: React.ReactNode; valueColor?: string }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }}>
      <span style={{ color: "var(--text-2)" }}>{label}</span>
      <span style={{ color: valueColor ?? "var(--text-1)", fontWeight: 500 }}>{value}</span>
    </div>
  );
}
