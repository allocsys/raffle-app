// Screen 9 — Top-up detail / confirm flow. See design.md pattern notes: crypto (USDT/BNB) shown
// with pill asset-tabs above a deposit block (QR + network label above the address, monospace
// truncated address + copy icon), no confirm button — a passive bg-accent status row instead,
// since the app can't do anything until the chain confirms. IRR gets a text-entry amount field +
// gateway picker (radio rows, ZarinPal pre-selected) with a CTA naming destination + amount before
// the redirect. Telegram Stars has no screen of its own (handled directly from Wallet).
//
// Wired to the real backend (PR#22's POST /api/wallet/topup + GET /api/wallet/topup/:id) instead
// of the old mock addresses/local-only trigger. Crypto (usdt/bnb) creates its request as soon as
// the screen mounts (or the asset tab changes) since there's no amount to collect first; IRR only
// creates its request when the user taps the gateway CTA, since amount+gateway are picked first.
// Either way, once a request exists we poll GET /topup/:id every ~4s until status leaves
// "pending" -- checkConfirmation is still a stub per-provider (see providers.ts), so in practice
// this will usually sit in the pending/waiting state; the polling loop and the failed/expired UI
// exist so real confirmation wiring later (or a manually-flipped row for testing) has somewhere to
// land. `onComplete` now carries the real GET /topup/:id result so App.tsx's FirstChargeBonus
// trigger uses actual isFirstChargeBonus/amountUsd/bonusAmountUsd instead of guessing.
import { useEffect, useRef, useState } from "react";
import { IconCopy, IconCheck, IconQrcode, IconAlertTriangle } from "@tabler/icons-react";
import { useLanguage, Ltr, Num } from "@/lib/i18n";
import { apiFetch } from "@/lib/api";

export type TopUpMethodId = "usdt" | "bnb" | "irr";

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

type RequestStatus = "idle" | "creating" | "pending" | "confirmed" | "failed" | "expired" | "error";

interface CryptoClientDetails {
  depositAddress: string;
  network: string;
  asset: string;
}

interface IrrClientDetails {
  redirectUrl: string;
  tomanAmount: number;
  gateway: string;
}

const GATEWAYS = [
  { id: "zarinpal", label: "ZarinPal" },
  { id: "idpay", label: "IDPay" },
  { id: "zibpay", label: "ZibPay" },
];

const POLL_INTERVAL_MS = 4000;

interface TopupCreateResponse {
  requestId: string;
  method: string;
  status: string;
  [key: string]: unknown;
}

interface TopupStatusResponse {
  id: string;
  method: string;
  status: "pending" | "confirmed" | "failed" | "expired";
  amountUsd: number | null;
  requestedAmount: number | null;
  gateway: string | null;
  providerRef: string | null;
  createdAt: number;
  confirmedAt: number | null;
  isFirstChargeBonus: boolean;
  bonusAmountUsd?: number;
}

export function TopUpDetail({ methodId, onBack, onComplete }: TopUpDetailProps) {
  const { strings, dir } = useLanguage();
  const [asset, setAsset] = useState<"usdt" | "bnb">(methodId === "bnb" ? "bnb" : "usdt");
  const [copied, setCopied] = useState(false);
  const [amountToman, setAmountToman] = useState("500000");
  const [gateway, setGateway] = useState(GATEWAYS[0].id);

  const [status, setStatus] = useState<RequestStatus>("idle");
  const [requestId, setRequestId] = useState<string | null>(null);
  const [cryptoDetails, setCryptoDetails] = useState<CryptoClientDetails | null>(null);
  const [irrDetails, setIrrDetails] = useState<IrrClientDetails | null>(null);

  const pollHandle = useRef<ReturnType<typeof setInterval> | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (pollHandle.current) clearInterval(pollHandle.current);
    };
  }, []);

  function stopPolling() {
    if (pollHandle.current) {
      clearInterval(pollHandle.current);
      pollHandle.current = null;
    }
  }

  function startPolling(id: string) {
    stopPolling();
    pollHandle.current = setInterval(() => checkStatus(id), POLL_INTERVAL_MS);
  }

  async function checkStatus(id: string) {
    try {
      const res = await apiFetch(`/api/wallet/topup/${id}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as TopupStatusResponse;
      if (!mountedRef.current) return;

      if (data.status === "pending") {
        setStatus("pending");
        return;
      }

      stopPolling();
      setStatus(data.status);

      if (data.status === "confirmed") {
        onComplete?.({
          amountUsd: data.amountUsd,
          isFirstChargeBonus: data.isFirstChargeBonus,
          bonusAmountUsd: data.bonusAmountUsd,
        });
      }
    } catch {
      if (!mountedRef.current) return;
      stopPolling();
      setStatus("error");
    }
  }

  async function createRequest(method: "usdt" | "bnb", opts?: undefined): Promise<void>;
  async function createRequest(method: "irr", opts: { requestedAmount: number; gateway: string }): Promise<void>;
  async function createRequest(
    method: "usdt" | "bnb" | "irr",
    opts?: { requestedAmount: number; gateway: string },
  ): Promise<void> {
    stopPolling();
    setStatus("creating");
    setRequestId(null);
    setCryptoDetails(null);
    setIrrDetails(null);

    try {
      const body: Record<string, unknown> = { method };
      if (method === "irr" && opts) {
        body.requestedAmount = opts.requestedAmount;
        body.gateway = opts.gateway;
      }
      const res = await apiFetch("/api/wallet/topup", { method: "POST", body });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as TopupCreateResponse;
      if (!mountedRef.current) return;

      setRequestId(data.requestId);
      if (method === "irr") {
        setIrrDetails({
          redirectUrl: data.redirectUrl as string,
          tomanAmount: data.tomanAmount as number,
          gateway: data.gateway as string,
        });
      } else {
        setCryptoDetails({
          depositAddress: data.depositAddress as string,
          network: data.network as string,
          asset: data.asset as string,
        });
      }
      setStatus("pending");
      startPolling(data.requestId);
    } catch {
      if (!mountedRef.current) return;
      setStatus("error");
    }
  }

  // Crypto (usdt/bnb): create the request as soon as the screen mounts, and again whenever the
  // user switches asset tabs (each asset is its own top-up request).
  useEffect(() => {
    if (methodId === "irr") return;
    createRequest(asset);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [methodId, asset]);

  function handleIrrContinue() {
    const toman = Number(amountToman || 0);
    createRequest("irr", { requestedAmount: toman, gateway }).then(() => {
      // irrDetails/redirectUrl is set inside createRequest right before this resolves; read it
      // from the response synchronously isn't possible here, so the redirect happens in the
      // effect below once irrDetails lands.
    });
  }

  const openedRedirectRef = useRef<string | null>(null);
  useEffect(() => {
    if (irrDetails && status === "pending" && openedRedirectRef.current !== irrDetails.redirectUrl) {
      openedRedirectRef.current = irrDetails.redirectUrl;
      window.open(irrDetails.redirectUrl, "_blank", "noopener,noreferrer");
    }
  }, [irrDetails, status]);

  const backButton = (
    <button
      onClick={onBack}
      style={{ background: "none", border: "none", color: "var(--text-2)", fontSize: 13, cursor: "pointer", padding: 0, textAlign: "start", width: "fit-content" }}
    >
      {dir === "rtl" ? "→" : "←"} {strings.topup.back}
    </button>
  );

  function renderStatusBanner() {
    if (status === "creating") {
      return (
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
          {strings.topup.creatingRequest}
        </div>
      );
    }

    if (status === "failed" || status === "expired" || status === "error") {
      const isExpired = status === "expired";
      const title = isExpired ? strings.topup.expiredTitle : strings.topup.failedTitle;
      const body = isExpired ? strings.topup.expiredBody : strings.topup.failedBody;
      return (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: 10,
            background: "var(--card)",
            border: "1px solid var(--danger)",
            borderRadius: "var(--radius-card)",
            padding: 20,
            textAlign: "center",
          }}
        >
          <IconAlertTriangle size={28} stroke={1.75} color="var(--danger)" />
          <span style={{ fontSize: 14, fontWeight: 700, color: "var(--text-1)" }}>{title}</span>
          <span style={{ fontSize: 13, color: "var(--text-2)" }}>{body}</span>
          <button
            onClick={() => {
              if (methodId === "irr") {
                setStatus("idle");
              } else {
                createRequest(asset);
              }
            }}
            style={{
              background: "var(--gold)",
              color: "var(--void)",
              border: "none",
              borderRadius: "var(--radius-sm)",
              padding: "10px 20px",
              fontSize: 13,
              fontWeight: 700,
              cursor: "pointer",
            }}
          >
            {strings.topup.tryAgain}
          </button>
        </div>
      );
    }

    return null;
  }

  if (methodId === "irr") {
    const selectedGatewayLabel = GATEWAYS.find((g) => g.id === gateway)?.label ?? "";
    const isBusy = status === "creating" || status === "pending";

    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 20, paddingTop: 16 }}>
        {backButton}
        <h2 style={{ fontFamily: "var(--font-heading)", fontSize: 20, fontWeight: 700, color: "var(--text-1)", margin: 0 }}>
          {strings.topup.title}
        </h2>

        {(status === "failed" || status === "expired" || status === "error" || status === "creating") &&
          renderStatusBanner()}

        {status === "pending" && irrDetails ? (
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              gap: 10,
              background: "var(--card)",
              border: "1px solid var(--hairline)",
              borderRadius: "var(--radius-card)",
              padding: 20,
              textAlign: "center",
            }}
          >
            <span style={{ fontSize: 14, color: "var(--text-1)" }}>
              {strings.topup.continueTo} {GATEWAYS.find((g) => g.id === irrDetails.gateway)?.label ?? irrDetails.gateway} ·{" "}
              <Num>{irrDetails.tomanAmount.toLocaleString()}</Num> IRR
            </span>
            <div
              style={{
                background: "var(--bg-accent)",
                color: "var(--gold)",
                borderRadius: "var(--radius-sm)",
                padding: "12px 14px",
                fontSize: 13,
                fontWeight: 500,
                width: "100%",
              }}
            >
              {strings.topup.waitingGatewayConfirmation}
            </div>
          </div>
        ) : status !== "creating" ? (
          <>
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
              onClick={handleIrrContinue}
              disabled={isBusy}
              style={{
                background: "var(--gold)",
                color: "var(--void)",
                border: "none",
                borderRadius: "var(--radius-sm)",
                padding: "16px 0",
                fontSize: 15,
                fontWeight: 700,
                cursor: isBusy ? "default" : "pointer",
                opacity: isBusy ? 0.6 : 1,
              }}
            >
              {strings.topup.continueTo} {selectedGatewayLabel} · <Num>{Number(amountToman || 0).toLocaleString()}</Num> IRR
            </button>
          </>
        ) : null}
      </div>
    );
  }

  const active = cryptoDetails;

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
            {id.toUpperCase()}
          </button>
        ))}
      </div>

      {(status === "failed" || status === "expired" || status === "error" || status === "creating") &&
        renderStatusBanner()}

      {status === "pending" && active && (
        <>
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
                  <Ltr>{active.depositAddress}</Ltr>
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
        </>
      )}
    </div>
  );
}
