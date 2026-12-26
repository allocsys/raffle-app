// Screen 9 — Manual top-up (26 Dec 2026 audit fix).
//
// The previous version presented USDT/BNB deposit addresses and an IRR gateway
// redirect as live payment rails; the backend providers behind them were
// hardcoded demo addresses / a mock gateway that could never confirm, so a
// real user could send money into a void. Per Joe's decision there is no real
// crypto/gateway integration for now: top-ups are MANUAL. The user pays
// outside the app (per support instructions), submits the amount + receipt
// reference here, and an admin reviews it (admin Reviews tab) before the
// wallet is credited. Telegram Stars remains the only in-app rail and is
// handled directly from Wallet.
//
// Contract: POST /api/wallet/topup
//   { amountUsd, method: "bank_transfer"|"crypto"|"other", receiptReference, note? }
//   -> { id|requestId, status: "pending" }

import { useState, type CSSProperties } from "react";
import { IconCircleCheck, IconAlertTriangle } from "@tabler/icons-react";
import { useLanguage } from "@/lib/i18n";
import { apiFetch } from "@/lib/api";

export type TopUpMethodId = "manual";

export interface TopUpCompleteResult {
  amountUsd: number | null;
  isFirstChargeBonus: boolean;
  bonusAmountUsd?: number;
}

interface TopUpDetailProps {
  methodId: TopUpMethodId;
  onBack?: () => void;
  onComplete?: (result: TopUpCompleteResult) => void;
}

type ManualMethod = "bank_transfer" | "crypto" | "other";
type SubmitState = "form" | "submitting" | "submitted" | "error";

export function TopUpDetail({ onBack }: TopUpDetailProps) {
  const { strings, dir } = useLanguage();
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState<ManualMethod>("bank_transfer");
  const [receiptReference, setReceiptReference] = useState("");
  const [note, setNote] = useState("");
  const [state, setState] = useState<SubmitState>("form");
  const [error, setError] = useState<string | null>(null);

  const methods: Array<{ id: ManualMethod; label: string }> = [
    { id: "bank_transfer", label: strings.topup.bankTransfer },
    { id: "crypto", label: strings.topup.cryptoTransfer },
    { id: "other", label: strings.topup.otherMethod },
  ];

  async function handleSubmit() {
    const amountUsd = Number(amount);
    if (!Number.isFinite(amountUsd) || amountUsd <= 0) {
      setError(strings.topup.invalidAmount);
      return;
    }
    if (!receiptReference.trim()) {
      setError(strings.topup.receiptRequired);
      return;
    }
    setError(null);
    setState("submitting");
    try {
      const res = await apiFetch("/api/wallet/topup", {
        method: "POST",
        body: {
          amountUsd,
          method,
          receiptReference: receiptReference.trim(),
          ...(note.trim() ? { note: note.trim() } : {}),
        },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setState("submitted");
    } catch {
      setState("error");
      setError(strings.topup.submitFailed);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20, paddingTop: 16 }}>
      <button
        onClick={onBack}
        style={{ background: "none", border: "none", color: "var(--text-2)", fontSize: 13, cursor: "pointer", padding: 0, textAlign: "start", width: "fit-content" }}
      >
        {dir === "rtl" ? "→" : "←"} {strings.topup.back}
      </button>
      <h2 style={{ fontFamily: "var(--font-heading)", fontSize: 20, fontWeight: 700, color: "var(--text-1)", margin: 0 }}>
        {strings.wallet.manualTopUp}
      </h2>

      {state === "submitted" ? (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            textAlign: "center",
            gap: 10,
            background: "var(--card)",
            border: "1px solid var(--hairline)",
            borderRadius: "var(--radius-card)",
            padding: 24,
          }}
        >
          <IconCircleCheck size={32} stroke={1.5} color="var(--text-success)" />
          <span style={{ fontSize: 15, fontWeight: 700, color: "var(--text-1)" }}>{strings.topup.submittedTitle}</span>
          <span style={{ fontSize: 13, color: "var(--text-2)" }}>{strings.topup.submittedBody}</span>
          <button onClick={onBack} style={primaryBtn}>
            {strings.topup.back}
          </button>
        </div>
      ) : (
        <>
          <p style={{ fontSize: 13, color: "var(--text-2)", margin: 0, lineHeight: 1.5 }}>{strings.topup.manualIntro}</p>

          <label style={fieldWrap}>
            <span style={fieldLabel}>{strings.topup.amountUsdLabel}</span>
            <input
              type="number"
              min="0"
              step="0.01"
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              style={inputStyle}
            />
          </label>

          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <span style={fieldLabel}>{strings.topup.methodLabel}</span>
            <div style={{ display: "flex", gap: 8 }}>
              {methods.map((m) => (
                <button
                  key={m.id}
                  onClick={() => setMethod(m.id)}
                  style={{
                    flex: 1,
                    padding: "8px 4px",
                    borderRadius: "var(--radius-sm)",
                    border: `1px solid ${method === m.id ? "var(--gold)" : "var(--hairline)"}`,
                    background: method === m.id ? "var(--bg-accent)" : "var(--surface-1)",
                    color: method === m.id ? "var(--gold)" : "var(--text-2)",
                    fontSize: 13,
                    fontWeight: 600,
                    cursor: "pointer",
                  }}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          <label style={fieldWrap}>
            <span style={fieldLabel}>{strings.topup.receiptReference}</span>
            <input
              type="text"
              value={receiptReference}
              onChange={(e) => setReceiptReference(e.target.value)}
              placeholder={strings.topup.receiptHint}
              maxLength={200}
              style={inputStyle}
            />
          </label>

          <label style={fieldWrap}>
            <span style={fieldLabel}>{strings.topup.noteLabel}</span>
            <textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={2}
              maxLength={500}
              style={{ ...inputStyle, resize: "vertical", fontFamily: "inherit" }}
            />
          </label>

          {error && (
            <div style={{ display: "flex", gap: 8, alignItems: "center", color: "var(--coral)", fontSize: 13 }}>
              <IconAlertTriangle size={16} stroke={1.75} />
              <span>{error}</span>
            </div>
          )}

          <button
            onClick={handleSubmit}
            disabled={state === "submitting"}
            style={{ ...primaryBtn, opacity: state === "submitting" ? 0.6 : 1 }}
          >
            {state === "submitting" ? strings.topup.submitting : strings.topup.submitManual}
          </button>
        </>
      )}
    </div>
  );
}

const fieldWrap: CSSProperties = { display: "flex", flexDirection: "column", gap: 6 };
const fieldLabel: CSSProperties = { fontSize: 12, color: "var(--text-2)" };
const inputStyle: CSSProperties = {
  background: "var(--surface-1)",
  border: "1px solid var(--hairline)",
  borderRadius: "var(--radius-sm)",
  padding: "12px 14px",
  fontSize: 15,
  color: "var(--text-1)",
};
const primaryBtn: CSSProperties = {
  background: "var(--gold)",
  color: "var(--void)",
  border: "none",
  borderRadius: "var(--radius-sm)",
  padding: "14px 20px",
  fontSize: 15,
  fontWeight: 700,
  cursor: "pointer",
};
