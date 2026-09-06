// Screen 4 — Wallet / top-up. See design.md pattern notes: hero balance card (with toman line per
// batch 4), expandable payment method rows (chevron-down for USDT/BNB/IRR, external-link for
// Telegram Stars since it hands off to Telegram's native invoice sheet), transaction history as a
// bordered row list. USDT/BNB/IRR rows route to screen 9's TopUpDetail (deposit address/QR or
// gateway picker); Telegram Stars still has no screen of its own and hands off straight to
// Telegram's native invoice sheet (stubbed).
//
// Balance + transaction history now come from the real GET /api/wallet backend
// (apps/backend/src/api/routes/wallet.ts). That endpoint returns `{ balanceUsd, transactions:
// [{ id, amountUsd, type, createdAt, itemTitle, quantity }] }`. Ticket-purchase rows are
// joined backend-side against items to display the item name and ticket quantity.
import { useState, useEffect, type CSSProperties } from "react";
import { IconChevronRight, IconExternalLink } from "@tabler/icons-react";
import { useLanguage, Num } from "@/lib/i18n";
import type { TopUpMethodId } from "@/screens/TopUpDetail";
import { apiFetch } from "@/lib/api";
import { usePlatformRate } from "@/lib/platformRate";
import type { Strings } from "@/lib/i18n";

interface WalletProps {
  onTopUp?: () => void;
  onSelectMethod?: (methodId: TopUpMethodId) => void;
}

type MethodId = "usdt" | "bnb" | "stars" | "irr";

const METHODS: Array<{ id: MethodId; title: string; description: string; external?: boolean }> = [
  { id: "usdt", title: "USDT (TRC20)", description: "Deposit address + QR" },
  { id: "bnb", title: "BNB (BEP20)", description: "Deposit address + QR" },
  { id: "stars", title: "Telegram Stars", description: "Pay with Telegram's native sheet", external: true },
  { id: "irr", title: "Iranian Rial", description: "Local gateway (ZarinPal)" },
];

type TxType =
  | "topup_crypto"
  | "topup_stars"
  | "topup_irr"
  | "ticket_purchase"
  | "refund"
  | "payout"
  | "referral_bonus"
  | "first_charge_bonus";

interface Transaction {
  id: string;
  amountUsd: number;
  type: TxType;
  createdAt: number;
  itemTitle?: string;
  quantity?: number;
}

function txLabel(type: TxType, txType: Strings["wallet"]["txType"]): string {
  switch (type) {
    case "topup_crypto":
      return txType.topupCrypto;
    case "topup_stars":
      return txType.topupStars;
    case "topup_irr":
      return txType.topupIrr;
    case "ticket_purchase":
      return txType.ticketPurchase;
    case "refund":
      return txType.refund;
    case "payout":
      return txType.payout;
    case "referral_bonus":
      return txType.referralBonus;
    case "first_charge_bonus":
      return txType.firstChargeBonus;
  }
}

// Pure digits + "/" punctuation, same as the countdown clock -- safe inside one <Num> isolate
// (see i18n.tsx's Num/Ltr anti-pattern notes: never mix a translated word with numbers in one
// isolate). No relative "Today"/"Yesterday" wording is used here for that reason.
function formatDate(ms: number): string {
  const d = new Date(ms);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}/${mm}/${dd}`;
}

export function Wallet({ onTopUp, onSelectMethod }: WalletProps) {
  const { strings } = useLanguage();
  const usdToTomanRate = usePlatformRate();
  const [balanceUsd, setBalanceUsd] = useState(0);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  useEffect(() => {
    let mounted = true;
    setLoading(true);
    setError(false);

    apiFetch("/api/wallet")
      .then(async (res) => {
        if (!res.ok) throw new Error(`Failed to load wallet (${res.status})`);
        const data = (await res.json()) as { balanceUsd: number; transactions: Transaction[] };
        if (!mounted) return;
        setBalanceUsd(data.balanceUsd);
        setTransactions(data.transactions);
        setLoading(false);
      })
      .catch(() => {
        if (!mounted) return;
        setError(true);
        setLoading(false);
      });

    return () => {
      mounted = false;
    };
  }, []);

  const balanceToman = Math.round(balanceUsd * usdToTomanRate);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <div
        style={{
          background: "var(--surface-2)",
          border: "1px solid var(--border)",
          borderRadius: "var(--radius-card)",
          padding: "20px 16px",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: 4,
        }}
      >
        <p style={{ fontSize: 12, color: "var(--text-secondary)", margin: 0 }}>{strings.wallet.balance}</p>
        {loading ? (
          <p style={{ fontSize: 14, color: "var(--text-muted)", margin: "8px 0" }}>{strings.wallet.loading}</p>
        ) : error ? (
          <p style={{ fontSize: 14, color: "var(--text-muted)", margin: "8px 0", textAlign: "center" }}>{strings.wallet.loadError}</p>
        ) : (
          <>
            <p style={{ fontSize: 28, fontWeight: 500, margin: 0 }}>
              <Num>${balanceUsd.toFixed(2)}</Num>
            </p>
            <p style={{ fontSize: 13, color: "var(--text-muted)", margin: 0 }}>
              ≈ <Num>{balanceToman.toLocaleString()}</Num> {strings.wallet.toman}
            </p>
          </>
        )}
        <button
          onClick={onTopUp}
          style={{
            marginTop: 10,
            background: "var(--accent)",
            color: "#fff",
            border: "none",
            borderRadius: "var(--radius-sm)",
            padding: "10px 20px",
            fontSize: 14,
            fontWeight: 500,
          }}
        >
          {strings.wallet.topUp}
        </button>
      </div>

      <section>
        <SectionLabel>{strings.wallet.topUpMethod}</SectionLabel>
        <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 8 }}>
          {METHODS.map((method) => (
            <div
              key={method.id}
              style={{
                border: "1px solid var(--border)",
                borderRadius: "var(--radius-sm)",
                overflow: "hidden",
              }}
            >
              <button
                onClick={() => {
                  if (!method.external) onSelectMethod?.(method.id as TopUpMethodId);
                  // Telegram Stars (external): stub — real handoff calls Bot API sendInvoice (XTR).
                }}
                style={{
                  width: "100%",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  background: "var(--surface-2)",
                  border: "none",
                  padding: "12px 14px",
                  textAlign: "start",
                }}
              >
                <span style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                  <span style={{ fontSize: 14, fontWeight: 500 }}>{method.title}</span>
                  <span style={{ fontSize: 12, color: "var(--text-muted)" }}>{method.description}</span>
                </span>
                {method.external ? (
                  <IconExternalLink size={18} stroke={1.75} color="var(--text-muted)" />
                ) : (
                  <IconChevronRight size={18} stroke={1.75} color="var(--text-muted)" />
                )}
              </button>
            </div>
          ))}
        </div>
      </section>

      <section>
        <SectionLabel>{strings.wallet.transactionHistory}</SectionLabel>
        {loading ? (
          <p style={{ fontSize: 13, color: "var(--text-muted)", marginTop: 8 }}>{strings.wallet.loading}</p>
        ) : error ? (
          <p style={{ fontSize: 13, color: "var(--text-muted)", marginTop: 8 }}>{strings.wallet.loadError}</p>
        ) : transactions.length === 0 ? (
          <p style={{ fontSize: 13, color: "var(--text-muted)", marginTop: 8 }}>{strings.wallet.noTransactions}</p>
        ) : (
          <div
            style={{
              marginTop: 8,
              border: "1px solid var(--border)",
              borderRadius: "var(--radius-sm)",
              overflow: "hidden",
            }}
          >
            {transactions.map((tx, i) => {
              const credit = tx.amountUsd >= 0;
              const titleText = tx.itemTitle || txLabel(tx.type, strings.wallet.txType);
              return (
                <div
                  key={tx.id}
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    padding: "12px 14px",
                    borderTop: i === 0 ? "none" : "1px solid var(--border)",
                  }}
                >
                  <span style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                    <span style={{ fontSize: 14, fontWeight: tx.itemTitle ? 500 : 400 }}>{titleText}</span>
                    <span style={{ fontSize: 12, color: "var(--text-muted)", display: "flex", alignItems: "center", gap: 4 }}>
                      {tx.quantity !== undefined && (
                        <>
                          <Num>{tx.quantity}</Num> {tx.quantity > 1 ? strings.wallet.ticketsWord : strings.wallet.ticketWord} ·{" "}
                        </>
                      )}
                      <Num>{formatDate(tx.createdAt)}</Num>
                    </span>
                  </span>
                  <span
                    style={{
                      fontSize: 14,
                      fontWeight: 500,
                      color: credit ? "var(--text-success)" : "var(--text-primary)",
                    }}
                  >
                    <Num>
                      {credit ? "+" : "−"}${Math.abs(tx.amountUsd).toFixed(2)}
                    </Num>
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

function SectionLabel({ children }: { children: string }) {
  const style: CSSProperties = { fontSize: 13, color: "var(--text-secondary)", margin: 0 };
  return <p style={style}>{children}</p>;
}
