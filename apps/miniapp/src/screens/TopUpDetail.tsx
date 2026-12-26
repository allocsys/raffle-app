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
//
// The form is shared: TopUpDetail (full screen, legacy route) and the Wallet
// top-up bottom sheet both render ManualTopUpForm.

import { useState, type CSSProperties } from "react";
import { IconCircleCheck, IconAlertTriangle } from "@tabler/icons-react";
import { useLanguage, Num } from "@/lib/i18n";
import { apiFetch } from "@/lib/api";
import { haptic } from "@/lib/telegram";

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

const AMOUNT_PRESETS_USD = [10, 25, 50, 100];

export function ManualTopUpForm({
  onSubmitted,
  onDone,
  doneLabel,
}: {
  /** Fired once the receipt is accepted for review (refresh pending lists). */
  onSubmitted?: () => void;
  /** Submitted-state button action (back / close sheet). */
  onDone?: () => void;
  doneLabel?: string;
}) {
  const { strings } = useLanguage();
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
      haptic("success");
      setState("submitted");
      onSubmitted?.();
    } catch {
      setState("error");
      setError(strings.topup.submitFailed);
    }
  }

  if (state === "submitted") {
    return (
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          textAlign: "center",
          gap: 10,
          background: "var(--surface-1)",
          border: "1px solid var(--hairline)",
          borderRadius: "var(--radius-card)",
          padding: 24,
        }}
      >
        <IconCircleCheck size={36} stroke={1.5} color="var(--teal-text)" />
        <span style={{ fontSize: 16, fontWeight: 700, color: "var(--text-1)" }}>
          {strings.topup.submittedTitle}
        </span>
        <span style={{ fontSize: 13, color: "var(--text-2)", lineHeight: 1.5 }}>
          {strings.topup.submittedBody}
        </span>
        {onDone && (
          <button onClick={onDone} className="btn-gold" style={{ padding: "0 28px", marginTop: 6 }}>
            {doneLabel ?? strings.topup.back}
          </button>
        )}
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <p style={{ fontSize: 13, color: "var(--text-2)", margin: 0, lineHeight: 1.5 }}>
        {strings.topup.manualIntro}
      </p>

      <div style={fieldWrap}>
        <label htmlFor="manual-topup-amount" style={fieldLabel}>
          {strings.topup.amountUsdLabel}
        </label>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {AMOUNT_PRESETS_USD.map((preset) => (
            <button
              key={preset}
              type="button"
              className="chip"
              data-active={amount === String(preset)}
              style={{ minHeight: 44 }}
              onClick={() => {
                haptic("select");
                setAmount(String(preset));
              }}
            >
              <Num>${preset}</Num>
            </button>
          ))}
        </div>
        <input
          id="manual-topup-amount"
          type="number"
          min="0"
          step="0.01"
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          style={inputStyle}
        />
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <span style={fieldLabel}>{strings.topup.methodLabel}</span>
        <div style={{ display: "flex", gap: 8 }} role="group" aria-label={strings.topup.methodLabel}>
          {methods.map((m) => (
            <button
              key={m.id}
              type="button"
              aria-pressed={method === m.id}
              onClick={() => {
                haptic("select");
                setMethod(m.id);
              }}
              style={{
                flex: 1,
                minHeight: 48,
                padding: "8px 4px",
                borderRadius: "var(--radius-sm)",
                border: `1px solid ${method === m.id ? "var(--gold)" : "var(--hairline)"}`,
                background: method === m.id ? "var(--bg-accent)" : "var(--surface-1)",
                color: method === m.id ? "var(--gold-text)" : "var(--text-2)",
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
        <div role="alert" style={{ display: "flex", gap: 8, alignItems: "center", color: "var(--coral-text)", fontSize: 13 }}>
          <IconAlertTriangle size={16} stroke={1.75} />
          <span>{error}</span>
        </div>
      )}

      <button
        onClick={handleSubmit}
        disabled={state === "submitting"}
        className="btn-gold"
        style={{ width: "100%", fontSize: 15 }}
      >
        {state === "submitting" ? strings.topup.submitting : strings.topup.submitManual}
      </button>
    </div>
  );
}

export function TopUpDetail({ onBack }: TopUpDetailProps) {
  const { strings, dir } = useLanguage();
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20, paddingTop: 16 }}>
      <button
        onClick={onBack}
        style={{
          background: "none",
          border: "none",
          color: "var(--text-2)",
          fontSize: 13,
          cursor: "pointer",
          padding: 0,
          textAlign: "start",
          width: "fit-content",
          minHeight: 44,
        }}
      >
        {dir === "rtl" ? "→" : "←"} {strings.topup.back}
      </button>
      <h2
        style={{
          fontFamily: "var(--font-heading)",
          fontSize: 20,
          fontWeight: 700,
          color: "var(--text-1)",
          margin: 0,
        }}
      >
        {strings.wallet.manualTopUp}
      </h2>
      <ManualTopUpForm onDone={onBack} doneLabel={strings.topup.back} />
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
  minHeight: 48,
  fontSize: 15,
  color: "var(--text-1)",
};
