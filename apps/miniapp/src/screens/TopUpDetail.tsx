// Screen 9 — Top-up detail / confirm flow. See design.md pattern notes: crypto (USDT/BNB) shown
// with pill asset-tabs above a deposit block (QR + network label above the address, monospace
// truncated address + copy icon), no confirm button — a passive bg-accent status row instead,
// since the app can't do anything until the chain confirms. IRR gets a text-entry amount field +
// gateway picker (radio rows, ZarinPal pre-selected) with a CTA naming destination + amount before
// the redirect. Telegram Stars has no screen of its own (handled directly from Wallet).
// Scaffold: mock addresses/QR placeholder, no real chain polling or gateway redirect wired yet.
// `onComplete` fires when the IRR flow's CTA is tapped, standing in for "redirected to gateway and
// came back having completed their first payment" so the first-charge-bonus moment (screen 11) has
// a real trigger to hang off of in this scaffold.
import { useState } from "react";
import { IconCopy, IconCheck, IconQrcode } from "@tabler/icons-react";
import { useLanguage, Ltr, Num } from "@/lib/i18n";

export type TopUpMethodId = "usdt" | "bnb" | "irr";

interface TopUpDetailProps {
  methodId: TopUpMethodId;
  onBack?: () => void;
  onComplete?: () => void;
}

const CRYPTO_ASSETS: Record<"usdt" | "bnb", { label: string; network: string; address: string }> = {
  usdt: { label: "USDT", network: "TRC20", address: "TXn9pQ2vK8mR4sYbW7cL1dZeH6fJ3gN5aP" },
  bnb: { label: "BNB", network: "BEP20", address: "0x8f2a1c6b4e9d3a7f5c1b0e8d2a4f6c9b1e3d5a7f" },
};

const GATEWAYS = [
  { id: "zarinpal", label: "ZarinPal" },
  { id: "idpay", label: "IDPay" },
  { id: "zibpay", label: "ZibPay" },
];

export function TopUpDetail({ methodId, onBack, onComplete }: TopUpDetailProps) {
  const { strings, dir } = useLanguage();
  const [asset, setAsset] = useState<"usdt" | "bnb">(methodId === "bnb" ? "bnb" : "usdt");
  const [copied, setCopied] = useState(false);
  const [amountToman, setAmountToman] = useState("500000");
  const [gateway, setGateway] = useState(GATEWAYS[0].id);

  const backButton = (
    <button
      onClick={onBack}
      style={{ background: "none", border: "none", color: "var(--text-2)", fontSize: 13, cursor: "pointer", padding: 0, textAlign: "start", width: "fit-content" }}
    >
      {dir === "rtl" ? "→" : "←"} {strings.topup.back}
    </button>
  );

  if (methodId === "irr") {
    const selectedGatewayLabel = GATEWAYS.find((g) => g.id === gateway)?.label ?? "";
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 20, paddingTop: 16 }}>
        {backButton}
        <h2 style={{ fontFamily: "var(--font-heading)", fontSize: 20, fontWeight: 700, color: "var(--text-1)", margin: 0 }}>
          {strings.topup.title}
        </h2>

        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <span style={{ fontSize: 12, color: "var(--text-2)" }}>{strings.topup.amountLabel}</span>
          <input
            type="number"
            value={amountToman}
            onChange={(e) => setAmountToman(e.target.value)}
            style={{
              background: "var(--surface-1)",
              border: "1px solid var(--hairline)",
              borderRadius: "var(--radius-sm)",
              padding: "12px 14px",
              fontSize: 15,
              color: "var(--text-1)",
            }}
          />
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <span style={{ fontSize: 12, color: "var(--text-2)" }}>{strings.topup.gateway}</span>
          <div style={{ border: "1px solid var(--hairline)", borderRadius: "var(--radius-sm)", overflow: "hidden" }}>
            {GATEWAYS.map((g, i) => (
              <button
                key={g.id}
                onClick={() => setGateway(g.id)}
                style={{
                  width: "100%",
                  display: "flex",
                  alignItems: "center",
                  gap: 10,
                  background: "var(--card)",
                  border: "none",
                  borderTop: i === 0 ? "none" : "1px solid var(--hairline)",
                  padding: "12px 14px",
                  textAlign: "start",
                  cursor: "pointer",
                }}
              >
                <span
                  style={{
                    width: 16,
                    height: 16,
                    borderRadius: "50%",
                    border: `2px solid ${gateway === g.id ? "var(--gold)" : "var(--hairline)"}`,
                    background: gateway === g.id ? "var(--gold)" : "transparent",
                    flexShrink: 0,
                  }}
                />
                <span style={{ fontSize: 14, color: "var(--text-1)" }}>{g.label}</span>
              </button>
            ))}
          </div>
        </div>

        <button
          onClick={onComplete}
          style={{
            background: "var(--gold)",
            color: "var(--void)",
            border: "none",
            borderRadius: "var(--radius-sm)",
            padding: "16px 0",
            fontSize: 15,
            fontWeight: 700,
            cursor: "pointer",
          }}
        >
          {strings.topup.continueTo} {selectedGatewayLabel} · <Num>{Number(amountToman || 0).toLocaleString()}</Num> IRR
        </button>
      </div>
    );
  }

  const active = CRYPTO_ASSETS[asset];

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20, paddingTop: 16 }}>
      {backButton}
      <h2 style={{ fontFamily: "var(--font-heading)", fontSize: 20, fontWeight: 700, color: "var(--text-1)", margin: 0 }}>
        {strings.topup.title}
      </h2>

      <div style={{ display: "flex", gap: 8 }}>
        {(["usdt", "bnb"] as const).map((id) => (
          <button
            key={id}
            onClick={() => setAsset(id)}
            style={{
              flex: 1,
              padding: "8px 0",
              borderRadius: "var(--radius-sm)",
              border: `1px solid ${asset === id ? "var(--gold)" : "var(--hairline)"}`,
              background: asset === id ? "var(--bg-accent)" : "var(--surface-1)",
              color: asset === id ? "var(--gold)" : "var(--text-2)",
              fontSize: 14,
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            {CRYPTO_ASSETS[id].label}
          </button>
        ))}
      </div>

      <div
        style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: 12,
          background: "var(--card)",
          border: "1px solid var(--hairline)",
          borderRadius: "var(--radius-card)",
          padding: 20,
        }}
      >
        <div
          style={{
            width: 140,
            height: 140,
            background: "var(--surface-1)",
            borderRadius: "var(--radius-sm)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            color: "var(--text-3)",
          }}
        >
          <IconQrcode size={64} stroke={1} />
        </div>

        <div style={{ width: "100%", display: "flex", flexDirection: "column", gap: 4, alignItems: "center" }}>
          <span style={{ fontSize: 11, color: "var(--text-2)", textTransform: "uppercase", letterSpacing: "0.05em" }}>
            {strings.topup.network}: <Ltr>{active.network}</Ltr>
          </span>
          <div style={{ display: "flex", alignItems: "center", gap: 8, maxWidth: "100%" }}>
            <span
              style={{
                fontFamily: "var(--font-mono, monospace)",
                fontSize: 12,
                color: "var(--text-1)",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
                maxWidth: 220,
              }}
            >
              <Ltr>{active.address}</Ltr>
            </span>
            <button
              onClick={() => {
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              }}
              style={{ background: "none", border: "none", color: "var(--gold)", cursor: "pointer", display: "flex" }}
              aria-label={strings.topup.copy}
            >
              {copied ? <IconCheck size={16} stroke={1.75} /> : <IconCopy size={16} stroke={1.75} />}
            </button>
          </div>
        </div>
      </div>

      <div
        style={{
          background: "var(--bg-accent)",
          color: "var(--gold)",
          borderRadius: "var(--radius-sm)",
          padding: "12px 14px",
          fontSize: 13,
          fontWeight: 500,
          textAlign: "center",
        }}
      >
        {strings.topup.waitingConfirmation}
      </div>
    </div>
  );
}
