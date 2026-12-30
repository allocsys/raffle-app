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
// Rial rail (convert-at-deposit): POST /api/wallet/topup
//   { method: "irr", amountRial, receiptReference, note? }
//   -> adds { currency: "IRR", amountRial, amountToman,
//             lockedRateTomanPerUsd, quotedAmountUsd }
// The rate locks at submission; credited USD is the locked quote and the
// balance stays USD. The form quotes live at GET /api/settings/rate.
//
// The form is shared: TopUpDetail (full screen, legacy route) and the Wallet
// top-up bottom sheet both render ManualTopUpForm.

import { useState, type CSSProperties } from "react";
import { IconCircleCheck, IconAlertTriangle } from "@tabler/icons-react";
import { useLanguage, Num } from "@/lib/i18n";
import { limitExceededMessage } from "@/lib/limitMessage";
import { apiFetch } from "@/lib/api";
import { haptic, openExternalLink } from "@/lib/telegram";
import { usePlatformRate, useMinDepositUsd } from "@/lib/platformRate";
import {
  instructionForMethod,
  normalizeTopUps,
  parseLimitExceeded,
  type TopUpPayload,
} from "@/lib/contracts";
import { usePaymentConfig } from "@/lib/paymentConfig";
import { formatGrouped, parseAmountInput, quoteUsdForToman, minDepositToman, tomanToRial } from "@/lib/wallet";
import { AmountSlider } from "@/components/AmountSlider";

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



/** Plain-text payment instructions from payment-config. Rendered as text
 *  only (React escaping, pre-wrap) — never HTML. Null = honest empty state:
 *  the existing support-instructions intro stays. */
export function PaymentInstructions({ method }: { method: string }) {
  const { strings } = useLanguage();
  const config = usePaymentConfig();
  const text = instructionForMethod(config, method);
  if (!text) return null;
  return (
    <div
      style={{
        background: "var(--surface-1)",
        border: "1px solid var(--hairline)",
        borderRadius: "var(--radius-card)",
        padding: "12px 14px",
        display: "flex",
        flexDirection: "column",
        gap: 6,
      }}
    >
      <span style={{ fontSize: 12, fontWeight: 700, color: "var(--gold-text)" }}>
        {strings.topup.paymentInstructionsTitle}
      </span>
      <p
        style={{
          fontSize: 13,
          color: "var(--text-1)",
          margin: 0,
          lineHeight: 1.6,
          whiteSpace: "pre-wrap",
          wordBreak: "break-word",
        }}
      >
        {text}
      </p>
    </div>
  );
}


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
  const { strings, language } = useLanguage();
  const minUsd = useMinDepositUsd();
  const minUsdMessage = strings.topup.invalidAmount.replace("{min}", String(minUsd));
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
    if (!Number.isFinite(amountUsd) || amountUsd < minUsd) {
      setError(minUsdMessage);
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
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        const limit = parseLimitExceeded(res.status, body);
        if (limit) {
          setState("error");
          setError(limitExceededMessage(limit, strings, language));
          return;
        }
        if (body?.error === "deposit_below_minimum") {
          setState("error");
          setError(minUsdMessage);
          return;
        }
        throw new Error(`HTTP ${res.status}`);
      }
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
      <PaymentInstructions method={method} />

      <div style={fieldWrap}>
        <label htmlFor="manual-topup-amount" style={fieldLabel}>
          {strings.topup.amountUsdLabel}
        </label>
        <AmountSlider
          ariaLabel={strings.topup.amountUsdLabel}
          value={Number(amount)}
          min={minUsd}
          max={Math.max(100, minUsd * 10)}
          step={1}
          format={(n) => `$${n}`}
          onChange={(n) => setAmount(String(n))}
        />
        <input
          id="manual-topup-amount"
          type="number"
          min={minUsd}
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



/** Rial top-up form: amount entered in toman, submitted in rial, credited in
 *  USD at the rate locked on submission. */
export function RialTopUpForm({
  onSubmitted,
  onDone,
  doneLabel,
}: {
  onSubmitted?: () => void;
  onDone?: () => void;
  doneLabel?: string;
}) {
  const { strings, language } = useLanguage();
  const usdToTomanRate = usePlatformRate();
  const [amountTomanRaw, setAmountTomanRaw] = useState("");
  const [receiptReference, setReceiptReference] = useState("");
  const [note, setNote] = useState("");
  const [state, setState] = useState<SubmitState>("form");
  const [error, setError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState<TopUpPayload | null>(null);
  const [quotedUsdAtSubmit, setQuotedUsdAtSubmit] = useState<number | null>(null);

  const amountToman = Math.floor(parseAmountInput(amountTomanRaw));
  const minToman = minDepositToman(usdToTomanRate, useMinDepositUsd());
  const minTomanMessage = strings.wallet.invalidRialAmount.replace("{min}", formatGrouped(minToman, language));
  const amountValid = Number.isFinite(amountToman) && amountToman >= minToman;
  const liveQuoteUsd = amountValid ? quoteUsdForToman(amountToman, usdToTomanRate) : NaN;

  async function handleSubmit() {
    if (!amountValid) {
      setError(minTomanMessage);
      return;
    }
    if (!receiptReference.trim()) {
      setError(strings.topup.receiptRequired);
      return;
    }
    setError(null);
    setState("submitting");
    setQuotedUsdAtSubmit(Number.isFinite(liveQuoteUsd) ? liveQuoteUsd : null);
    try {
      const res = await apiFetch("/api/wallet/topup", {
        method: "POST",
        body: {
          method: "irr",
          amountRial: tomanToRial(amountToman),
          receiptReference: receiptReference.trim(),
          ...(note.trim() ? { note: note.trim() } : {}),
        },
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        const limit = parseLimitExceeded(res.status, body);
        if (limit) {
          setState("error");
          setError(limitExceededMessage(limit, strings, language));
          return;
        }
        if (body?.error === "deposit_below_minimum") {
          setState("error");
          setError(minTomanMessage);
          return;
        }
        throw new Error(`HTTP ${res.status}`);
      }
      const data = normalizeTopUps(await res.json().catch(() => null))[0] ?? null;
      haptic("success");
      setSubmitted(data);
      setState("submitted");
      onSubmitted?.();
    } catch {
      setState("error");
      setError(strings.topup.submitFailed);
    }
  }

  if (state === "submitted") {
    const lockedRate = submitted?.lockedRateTomanPerUsd;
    const creditedUsd = submitted?.quotedAmountUsd ?? submitted?.amountUsd;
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
        <span style={{ fontSize: 14, color: "var(--text-1)", fontWeight: 600 }}>
          {formatGrouped(submitted?.amountToman ?? amountToman, language)} {strings.wallet.toman}
        </span>
        {lockedRate != null && (
          <span style={{ fontSize: 13, color: "var(--text-2)" }}>
            {strings.wallet.lockedRateWord}: <Num>1 USD = {formatGrouped(lockedRate, "en")}</Num>{" "}
            {strings.wallet.toman}
          </span>
        )}
        {creditedUsd != null ? (
          <span style={{ fontSize: 13, color: "var(--text-2)" }}>
            {strings.wallet.creditedUsdWord}: <Num>${creditedUsd.toFixed(2)}</Num>
          </span>
        ) : quotedUsdAtSubmit != null ? (
          <span style={{ fontSize: 13, color: "var(--text-2)" }}>
            {strings.wallet.usdQuoteWord}: <Num>${quotedUsdAtSubmit.toFixed(2)}</Num>
            <span style={{ display: "block", fontSize: 12, marginTop: 2 }}>
              {strings.wallet.quoteEstimateNote}
            </span>
          </span>
        ) : null}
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
      <p style={{ fontSize: 13, color: "var(--text-1)", margin: 0, lineHeight: 1.5, fontWeight: 600 }}>
        {strings.wallet.rateLockedNote}
      </p>
      <PaymentInstructions method="irr" />

      <div style={fieldWrap}>
        <label htmlFor="rial-topup-amount" style={fieldLabel}>
          {strings.wallet.rialAmountTomanLabel}
        </label>
        <AmountSlider
          ariaLabel={strings.wallet.rialAmountTomanLabel}
          value={amountToman}
          min={minToman}
          max={50_000_000}
          step={10_000}
          log
          format={(n) => `${formatGrouped(n, language)} ${strings.wallet.toman}`}
          onChange={(n) => setAmountTomanRaw(String(n))}
        />
        <input
          id="rial-topup-amount"
          type="text"
          inputMode="numeric"
          value={amountTomanRaw}
          onChange={(e) => setAmountTomanRaw(e.target.value)}
          style={inputStyle}
        />
        {amountValid && (
          <span style={{ fontSize: 13, color: "var(--text-2)", lineHeight: 1.6 }}>
            {Number.isFinite(liveQuoteUsd) && (
              <>
                {strings.wallet.usdQuoteWord}: <Num>${liveQuoteUsd.toFixed(2)}</Num> ·{" "}
                {strings.wallet.currentRateWord}:{" "}
                <Num>1 USD = {formatGrouped(usdToTomanRate, "en")}</Num> {strings.wallet.toman}
              </>
            )}
          </span>
        )}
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

interface TonInvoice {
  address: string;
  comment: string;
  amountTon: number;
  amountUsd: number;
  paymentUrl: string;
}

/** TON top-up: the backend returns an address + comment and credits on-chain. */
export function TonTopUpForm({ onSubmitted }: { onSubmitted?: () => void }) {
  const { strings, language } = useLanguage();
  const minUsd = useMinDepositUsd();
  const minUsdMessage = strings.topup.invalidAmount.replace("{min}", String(minUsd));
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [invoice, setInvoice] = useState<TonInvoice | null>(null);

  async function handleSubmit() {
    const amountUsd = Number(amount);
    if (!Number.isFinite(amountUsd) || amountUsd < minUsd) {
      setError(minUsdMessage);
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const res = await apiFetch("/api/wallet/topup", {
        method: "POST",
        body: { method: "ton", amountUsd },
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        const limit = parseLimitExceeded(res.status, data);
        setError(
          limit
            ? limitExceededMessage(limit, strings, language)
            : (data as { error?: string } | null)?.error === "deposit_below_minimum"
              ? minUsdMessage
              : strings.wallet.tonUnavailable,
        );
        return;
      }
      haptic("success");
      setInvoice(data as TonInvoice);
      onSubmitted?.();
    } catch {
      setError(strings.topup.submitFailed);
    } finally {
      setBusy(false);
    }
  }

  if (invoice) {
    const rows = [
      { label: strings.wallet.tonAmountToSend, value: String(invoice.amountTon), unit: "TON" },
      { label: strings.wallet.tonAddress, value: invoice.address },
      { label: strings.wallet.tonComment, value: invoice.comment },
    ];
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        {rows.map((row) => (
          <div key={row.label} style={fieldWrap}>
            <span style={fieldLabel}>{row.label}</span>
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <span style={{ ...inputStyle, flex: 1, wordBreak: "break-all" }}>
                <Num>
                  {row.value} {row.unit}
                </Num>
              </span>
              <button
                type="button"
                className="chip"
                style={{ minHeight: 44 }}
                aria-label={`${strings.wallet.tonCopy} ${row.label}`}
                onClick={() => {
                  haptic("select");
                  void navigator.clipboard?.writeText(row.value);
                }}
              >
                {strings.wallet.tonCopy}
              </button>
            </div>
          </div>
        ))}
        <p role="alert" style={{ fontSize: 13, color: "var(--coral-text)", margin: 0 }}>
          {strings.wallet.tonCommentWarning}
        </p>
        <button
          className="btn-gold"
          style={{ width: "100%", fontSize: 15 }}
          onClick={() => openExternalLink(invoice.paymentUrl)}
        >
          {strings.wallet.tonOpenWallet}
        </button>
        <p style={{ fontSize: 13, color: "var(--text-2)", margin: 0, lineHeight: 1.5 }}>
          {strings.wallet.tonAutoCredit}
        </p>
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <label style={fieldWrap}>
        <span style={fieldLabel}>{strings.topup.amountUsdLabel}</span>
        <input
          type="number"
          min={minUsd}
          step="0.01"
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          style={inputStyle}
        />
      </label>
      {error && (
        <div role="alert" style={{ color: "var(--coral-text)", fontSize: 13 }}>
          {error}
        </div>
      )}
      <button
        onClick={handleSubmit}
        disabled={busy}
        className="btn-gold"
        style={{ width: "100%", fontSize: 15 }}
      >
        {busy ? strings.topup.submitting : strings.wallet.continueWord}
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
