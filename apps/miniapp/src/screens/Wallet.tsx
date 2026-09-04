// Screen 4 — Wallet / top-up. See design.md pattern notes: hero balance card (with toman line per
// batch 4), expandable payment method rows (chevron-down for USDT/BNB/IRR, external-link for
// Telegram Stars since it hands off to Telegram's native invoice sheet), transaction history as a
// bordered row list. Scaffold: mock data, expand state is local-only, no real top-up flow wired
// (that's screen 9, out of scope here) — expanding a row just reveals a placeholder next-step note.
import { useState, type CSSProperties } from "react";
import { IconChevronDown, IconExternalLink } from "@tabler/icons-react";
import { useLanguage, Ltr } from "@/lib/i18n";

interface WalletProps {
  onTopUp?: () => void;
}

const MOCK_BALANCE = { usd: 24.5, toman: 14_210_000 };

type MethodId = "usdt" | "bnb" | "stars" | "irr";

const METHODS: Array<{ id: MethodId; title: string; description: string; external?: boolean }> = [
  { id: "usdt", title: "USDT (TRC20)", description: "Deposit address + QR" },
  { id: "bnb", title: "BNB (BEP20)", description: "Deposit address + QR" },
  { id: "stars", title: "Telegram Stars", description: "Pay with Telegram's native sheet", external: true },
  { id: "irr", title: "Iranian Rial", description: "Local gateway (ZarinPal)" },
];

const MOCK_TRANSACTIONS = [
  { id: "t1", label: "Top-up · USDT", amountUsd: 20, credit: true, dateLabel: "Today" },
  { id: "t2", label: "iPhone 16 Pro · 5 tickets", amountUsd: 5, credit: false, dateLabel: "Yesterday" },
  { id: "t3", label: "Top-up · Telegram Stars", amountUsd: 10, credit: true, dateLabel: "3d ago" },
];

export function Wallet({ onTopUp }: WalletProps) {
  const { strings } = useLanguage();
  const [expanded, setExpanded] = useState<MethodId | null>(null);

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
        <p style={{ fontSize: 28, fontWeight: 500, margin: 0 }}>
          <Ltr>${MOCK_BALANCE.usd.toFixed(2)}</Ltr>
        </p>
        <p style={{ fontSize: 13, color: "var(--text-muted)", margin: 0 }}>
          ≈ <Ltr>{MOCK_BALANCE.toman.toLocaleString()}</Ltr> {strings.wallet.toman}
        </p>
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
          {METHODS.map((method) => {
            const isOpen = expanded === method.id;
            return (
              <div
                key={method.id}
                style={{
                  border: "1px solid var(--border)",
                  borderRadius: "var(--radius-sm)",
                  overflow: "hidden",
                }}
              >
                <button
                  onClick={() => setExpanded(isOpen ? null : method.id)}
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
                    <IconChevronDown
                      size={18}
                      stroke={1.75}
                      color="var(--text-muted)"
                      style={{
                        transform: isOpen ? "rotate(180deg)" : "none",
                        transition: "transform 0.15s ease",
                      }}
                    />
                  )}
                </button>
                {!method.external && isOpen && (
                  <div
                    style={{
                      padding: "0 14px 12px",
                      fontSize: 12,
                      color: "var(--text-muted)",
                    }}
                  >
                    {/* TODO: wire to screen 9 top-up detail flow */}
                    {strings.wallet.depositDetails}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      <section>
        <SectionLabel>{strings.wallet.transactionHistory}</SectionLabel>
        <div
          style={{
            marginTop: 8,
            border: "1px solid var(--border)",
            borderRadius: "var(--radius-sm)",
            overflow: "hidden",
          }}
        >
          {MOCK_TRANSACTIONS.map((tx, i) => (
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
                <span style={{ fontSize: 14 }}>{tx.label}</span>
                <span style={{ fontSize: 12, color: "var(--text-muted)" }}>{tx.dateLabel}</span>
              </span>
              <span
                style={{
                  fontSize: 14,
                  fontWeight: 500,
                  color: tx.credit ? "var(--text-success)" : "var(--text-primary)",
                }}
              >
                <Ltr>
                  {tx.credit ? "+" : "−"}${tx.amountUsd.toFixed(2)}
                </Ltr>
              </span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

function SectionLabel({ children }: { children: string }) {
  const style: CSSProperties = { fontSize: 13, color: "var(--text-secondary)", margin: 0 };
  return <p style={style}>{children}</p>;
}
