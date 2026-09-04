// Screen 11 — First-charge bonus moment. See design.md pattern notes: a MODAL (not a toast) since
// it fires exactly once per user, on their first successful top-up. Icon-in-circle uses bg-accent
// (not bg-success) — deliberately distinct from the KYC-verified circle, since this is a promotional
// moment not a correctness confirmation. Balance breakdown (top-up / bonus / new total) as a nested
// surface-1 label/value block, same pattern as the draw/winner facts list. No confetti/motion
// flourish. Single "Continue" CTA dismisses back to wallet.
import { IconGift } from "@tabler/icons-react";
import { useLanguage, Ltr } from "@/lib/i18n";

interface FirstChargeBonusProps {
  topUpUsd: number;
  bonusUsd: number;
  onContinue?: () => void;
}

export function FirstChargeBonus({ topUpUsd, bonusUsd, onContinue }: FirstChargeBonusProps) {
  const { strings } = useLanguage();
  const total = topUpUsd + bonusUsd;

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(18, 16, 28, 0.7)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 20,
        zIndex: 50,
      }}
    >
      <div
        style={{
          width: "100%",
          maxWidth: 360,
          background: "var(--card)",
          border: "1px solid var(--hairline)",
          borderRadius: "var(--radius-card)",
          padding: 24,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: 16,
        }}
      >
        <div
          style={{
            width: 56,
            height: 56,
            borderRadius: "50%",
            background: "var(--bg-accent)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <IconGift size={28} stroke={1.75} color="var(--gold)" />
        </div>

        <p style={{ fontSize: 17, fontWeight: 700, color: "var(--text-1)", margin: 0, textAlign: "center" }}>
          {strings.bonus.title}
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
          <FactRow label={strings.bonus.topUpLabel} value={<Ltr>${topUpUsd.toFixed(2)}</Ltr>} />
          <FactRow label={strings.bonus.bonusLabel} value={<Ltr>+${bonusUsd.toFixed(2)}</Ltr>} valueColor="var(--text-success)" />
          <FactRow label={strings.bonus.newTotalLabel} value={<Ltr>${total.toFixed(2)}</Ltr>} bold />
        </div>

        <button
          onClick={onContinue}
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
          {strings.bonus.continueCta}
        </button>
      </div>
    </div>
  );
}

function FactRow({
  label,
  value,
  bold,
  valueColor,
}: {
  label: string;
  value: React.ReactNode;
  bold?: boolean;
  valueColor?: string;
}) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }}>
      <span style={{ color: "var(--text-2)" }}>{label}</span>
      <span style={{ color: valueColor ?? "var(--text-1)", fontWeight: bold ? 700 : 500 }}>{value}</span>
    </div>
  );
}
