// Screen 9 — Top-up detail / confirm flow. Wires real backend endpoints:
// POST /api/wallet/topup and GET /api/wallet/topup/:id.
// Supports USDT, BNB, and IRR methods with polling, error/expired/failed states,
// and first-charge bonus data passing.

import { useState, useEffect } from "react";
import { IconCopy, IconCheck, IconQrcode, IconAlertCircle, IconClock } from "@tabler/icons-react";
import { useLanguage, Ltr, Num } from "@/lib/i18n";
import { apiFetch } from "@/lib/api";

export type TopUpMethodId = "usdt" | "bnb" | "irr";

interface TopUpDetailProps {
  methodId: TopUpMethodId;
  onBack?: () => void;
  onComplete?: (data: { isFirstChargeBonus: boolean; amountUsd: number; bonusAmountUsd?: number }) => void;
}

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

  // API states
  const [loading, setLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [requestId, setRequestId] = useState<string | null>(null);
  const [status, setStatus] = useState<"pending" | "confirmed" | "failed" | "expired">("pending");
  const [clientDetails, setClientDetails] = useState<any>(null);

  // Create top-up request on mount (or when IRR user submits amount)
  const createTopUpRequest = async (overrideMethod?: "usdt" | "bnb" | "irr", overrideAsset?: string) => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const m = overrideMethod ?? methodId;
      const body: any = { method: m === "usdt" || m === "bnb" ? (overrideAsset ?? asset) : "irr" };
      if (m === "irr") {
        body.requestedAmount = Number(amountToman) || 500000;
        body.gateway = gateway;
      }

      const res = await apiFetch("/api/wallet/topup", {
        method: "POST",
        body,
      });

      if (!res.ok) {
        const txt = await res.text().catch(() => "");
        throw new Error(`HTTP ${res.status}${txt ? `: ${txt}` : ""}`);
      }

      const data = await res.json();
      setRequestId(data.requestId);
      setStatus(data.status ?? "pending");
      setClientDetails(data);
      setLoading(false);

      if (m === "irr" && data.redirectUrl) {
        window.location.href = data.redirectUrl;
      }
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setLoading(false);
    }
  };

  useEffect(() => {
    if (methodId !== "irr") {
      createTopUpRequest(methodId, asset);
    } else {
      setLoading(false);
    }
  }, [methodId, asset]);

  // Polling GET /api/wallet/topup/:id while pending
  useEffect(() => {
    if (!requestId || status !== "pending") return;

    const interval = setInterval(async () => {
      try {
        const res = await apiFetch(`/api/wallet/topup/${requestId}`);
        if (!res.ok) return;
        const data = await res.json();
        if (data.status && data.status !== status) {
          setStatus(data.status);
          if (data.status === "confirmed") {
            clearInterval(interval);
            onComplete?.({
              isFirstChargeBonus: !!data.isFirstChargeBonus,
              amountUsd: Number(data.amountUsd ?? 0),
              bonusAmountUsd: data.bonusAmountUsd ? Number(data.bonusAmountUsd) : undefined,
            });
          } else if (data.status === "failed" || data.status === "expired") {
            clearInterval(interval);
          }
        }
      } catch {
        // ignore polling network blips
      }
    }, 4000);

    return () => clearInterval(interval);
  }, [requestId, status, onComplete]);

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

        {errorMsg && (
          <div style={{ background: "var(--bg-error, #fee2e2)", color: "var(--text-error, #dc2626)", padding: 12, borderRadius: "var(--radius-sm)", fontSize: 13 }}>
            {errorMsg}
          </div>
        )}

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
          onClick={() => createTopUpRequest("irr")}
          disabled={loading}
          style={{
            background: "var(--gold)",
            color: "var(--void)",
            border: "none",
            borderRadius: "var(--radius-sm)",
            padding: "16px 0",
            fontSize: 15,
            fontWeight: 700,
            cursor: loading ? "wait" : "pointer",
            opacity: loading ? 0.7 : 1,
          }}
        >
          {loading ? "..." : `${strings.topup.continueTo} ${selectedGatewayLabel} · `}
          {!loading && <Num>{Number(amountToman || 0).toLocaleString()}</Num>} {!loading && "IRR"}
        </button>
      </div>
    );
  }

  const depositAddress = clientDetails?.depositAddress ?? "...";
  const activeNetwork = clientDetails?.network ?? (asset === "usdt" ? "TRC20" : "BEP20");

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
            onClick={() => {
              setAsset(id);
              createTopUpRequest(methodId, id);
            }}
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
            {id.toUpperCase()}
          </button>
        ))}
      </div>

      {errorMsg && (
        <div style={{ background: "var(--bg-error, #fee2e2)", color: "var(--text-error, #dc2626)", padding: 12, borderRadius: "var(--radius-sm)", fontSize: 13 }}>
          {errorMsg}
        </div>
      )}

      {status === "failed" || status === "expired" ? (
        <div
          style={{
            background: "var(--card)",
            border: "1px solid var(--hairline)",
            borderRadius: "var(--radius-card)",
            padding: 32,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: 16,
            textAlign: "center",
          }}
        >
          <div
            style={{
              width: 56,
              height: 56,
              borderRadius: "50%",
              background: "var(--bg-error, #fee2e2)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              color: "var(--text-error, #dc2626)",
            }}
          >
            {status === "expired" ? <IconClock size={28} stroke={1.75} /> : <IconAlertCircle size={28} stroke={1.75} />}
          </div>
          <div>
            <p style={{ fontSize: 16, fontWeight: 700, color: "var(--text-1)", margin: "0 0 4px" }}>
              {status === "expired" ? "Top-up Request Expired" : "Top-up Failed"}
            </p>
            <p style={{ fontSize: 13, color: "var(--text-2)", margin: 0 }}>
              {status === "expired" ? "The time window for this deposit has expired." : "We were unable to confirm your payment."}
            </p>
          </div>
          <button
            onClick={() => createTopUpRequest(methodId, asset)}
            style={{
              background: "var(--gold)",
              color: "var(--void)",
              border: "none",
              borderRadius: "var(--radius-sm)",
              padding: "12px 24px",
              fontSize: 14,
              fontWeight: 700,
              cursor: "pointer",
            }}
          >
            Try Again
          </button>
        </div>
      ) : (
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
              {strings.topup.network}: <Ltr>{activeNetwork}</Ltr>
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
                <Ltr>{depositAddress}</Ltr>
              </span>
              <button
                onClick={() => {
                  navigator.clipboard.writeText(depositAddress);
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
      )}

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
        {status === "confirmed" ? "Payment Confirmed!" : loading ? "Creating request..." : strings.topup.waitingConfirmation}
      </div>
    </div>
  );
}
