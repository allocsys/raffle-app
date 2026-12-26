// Screen 4 — Wallet: balance, top-up, withdrawals, transaction history.
//
// Top-up rails (26 Dec 2026 audit): USDT/BNB/IRR were presented as live but
// backed by demo addresses / a mock gateway, so they are REMOVED. Remaining:
// manual top-up with receipt review (TopUpDetail) and Telegram Stars with a
// user-chosen amount. Withdrawals are manual too: POST/GET
// /api/wallet/withdrawals, reviewed by an admin before payout.
import { useState, useEffect, useRef, useCallback, type CSSProperties } from "react";
import { IconArrowDownLeft, IconArrowUpRight, IconBell, IconChevronRight, IconExternalLink, IconAlertTriangle, IconTicket, IconWallet } from "@tabler/icons-react";
import { EmptyState, ErrorState } from "@/components/ui";
import { haptic } from "@/lib/telegram";
import { useLanguage, Num } from "@/lib/i18n";
import type { TopUpMethodId, TopUpCompleteResult } from "@/screens/TopUpDetail";
import { apiFetch } from "@/lib/api";
import {
  normalizeNotifications,
  normalizeStarsQuote,
  normalizeTopUps,
  type NotificationPayload,
  type StarsQuote,
  type TopUpPayload,
} from "@/lib/contracts";
import { openTelegramInvoice } from "@/lib/telegram";
import { usePlatformRate } from "@/lib/platformRate";
import type { Strings } from "@/lib/i18n";

interface WalletProps {
  onTopUp?: () => void;
  onSelectMethod?: (methodId: TopUpMethodId) => void;
  onStarsComplete?: (result: TopUpCompleteResult) => void;
}

type StarsFlowStatus = "idle" | "creating" | "confirming" | "failed";

const STARS_POLL_INTERVAL_MS = 4000;
// Bounded polling: stop after ~2 minutes instead of spinning forever.
const STARS_POLL_MAX_ATTEMPTS = 30;

type MethodId = "manual" | "stars";

type TxType =
  | "topup_crypto"
  | "topup_stars"
  | "topup_irr"
  | "ticket_purchase"
  | "refund"
  | "payout"
  | "referral_bonus"
  | "first_charge_bonus"
  | "withdrawal"
  | "topup_manual";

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
    case "withdrawal":
      return txType.withdrawal;
    case "topup_manual":
      return txType.topupManual;
    default:
      return type;
  }
}

export interface Withdrawal {
  id: string;
  amountUsd: number;
  status: string;
  method?: string;
  destination?: string;
  createdAt?: number | string;
}

export function normalizeWithdrawals(data: unknown): Withdrawal[] {
  const list = Array.isArray(data)
    ? data
    : ((data as Record<string, unknown>)?.withdrawals ??
       (data as Record<string, unknown>)?.items ??
       []);
  if (!Array.isArray(list)) return [];
  return list.map((raw: any) => ({
    id: String(raw.id),
    amountUsd: Number(raw.amountUsd ?? raw.amount ?? 0),
    status: String(raw.status ?? "pending"),
    method: raw.method,
    destination: raw.destination,
    createdAt: raw.createdAt,
  }));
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

export function Wallet({ onTopUp, onSelectMethod, onStarsComplete }: WalletProps) {
  const { strings } = useLanguage();
  const usdToTomanRate = usePlatformRate();
  const [balanceUsd, setBalanceUsd] = useState(0);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  const [starsStatus, setStarsStatus] = useState<StarsFlowStatus>("idle");
  const [starsAmount, setStarsAmount] = useState("100");
  const starsPollAttempts = useRef(0);
  const [withdrawals, setWithdrawals] = useState<Withdrawal[]>([]);
  const [topUps, setTopUps] = useState<TopUpPayload[]>([]);
  const [notifications, setNotifications] = useState<NotificationPayload[]>([]);
  const [readNotificationIds, setReadNotificationIds] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem("read-notifications") ?? "[]") as string[]);
    } catch {
      return new Set();
    }
  });
  const [starsQuote, setStarsQuote] = useState<StarsQuote | null>(null);
  const [withdrawAmount, setWithdrawAmount] = useState("");
  const [withdrawMethod, setWithdrawMethod] = useState<"bank_transfer" | "crypto" | "other">("bank_transfer");
  const [withdrawDestination, setWithdrawDestination] = useState("");
  const [withdrawState, setWithdrawState] = useState<"idle" | "submitting" | "submitted" | "error">("idle");
  const starsPollHandle = useRef<ReturnType<typeof setInterval> | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (starsPollHandle.current) clearInterval(starsPollHandle.current);
    };
  }, []);

  const loadWallet = useCallback(async (initial: boolean) => {
    if (initial) {
      setLoading(true);
      setError(false);
    }
    try {
      const res = await apiFetch("/api/wallet");
      if (!res.ok) throw new Error(`Failed to load wallet (${res.status})`);
      const data = (await res.json()) as { balanceUsd: number; transactions: Transaction[] };
      if (!mountedRef.current) return;
      setBalanceUsd(data.balanceUsd);
      setTransactions(data.transactions ?? []);
      setError(false);
    } catch {
      if (mountedRef.current && initial) setError(true);
    } finally {
      if (mountedRef.current && initial) setLoading(false);
    }
  }, []);

  const loadWithdrawals = useCallback(async () => {
    try {
      const res = await apiFetch("/api/wallet/withdrawals");
      if (!res.ok) return;
      const data = await res.json().catch(() => null);
      if (mountedRef.current) setWithdrawals(normalizeWithdrawals(data));
    } catch {
      // Non-fatal: section just stays empty until the endpoint exists.
    }
  }, []);

  const loadTopUpsAndNotifications = useCallback(async () => {
    try {
      const [topUpRes, notifRes] = await Promise.all([
        apiFetch("/api/wallet/topup"),
        apiFetch("/api/wallet/notifications"),
      ]);
      if (!mountedRef.current) return;
      if (topUpRes.ok) setTopUps(normalizeTopUps(await topUpRes.json().catch(() => null)));
      if (notifRes.ok)
        setNotifications(normalizeNotifications(await notifRes.json().catch(() => null)));
    } catch {
      // Non-fatal sections.
    }
  }, []);

  useEffect(() => {
    void loadWallet(true);
    void loadWithdrawals();
    void loadTopUpsAndNotifications();
    const interval = setInterval(() => {
      if (document.visibilityState === "visible") {
        void loadWallet(false);
        void loadWithdrawals();
        void loadTopUpsAndNotifications();
      }
    }, 60_000);
    return () => clearInterval(interval);
  }, [loadWallet, loadWithdrawals, loadTopUpsAndNotifications]);

  const balanceToman = Math.round(balanceUsd * usdToTomanRate);

  function stopStarsPolling() {
    if (starsPollHandle.current) {
      clearInterval(starsPollHandle.current);
      starsPollHandle.current = null;
    }
  }

  async function checkStarsStatus(id: string) {
    starsPollAttempts.current += 1;
    if (starsPollAttempts.current > STARS_POLL_MAX_ATTEMPTS) {
      stopStarsPolling();
      setStarsStatus("failed");
      return;
    }
    try {
      // Status by id when the quote carried one; otherwise list and take the
      // newest Stars top-up (contract quote has no guaranteed id field).
      const res = await apiFetch(id ? `/api/wallet/topup/${id}` : "/api/wallet/topup");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const list = normalizeTopUps(await res.json().catch(() => null));
      const data = id ? list[0] : (list.find((t) => t.method === "stars") ?? list[0]);
      if (!mountedRef.current || !data) return;
      const status = data.status.toLowerCase();
      if (status === "pending" || status === "processing") return;
      stopStarsPolling();
      if (status === "confirmed" || status === "approved" || status === "completed") {
        setStarsStatus("idle");
        void loadWallet(false);
        void loadTopUpsAndNotifications();
        onStarsComplete?.({
          amountUsd: data.amountUsd ?? starsQuote?.quotedAmountUsd ?? null,
          isFirstChargeBonus: Boolean(data.isFirstChargeBonus),
          bonusAmountUsd: data.bonusAmountUsd,
        });
      } else {
        setStarsStatus("failed");
      }
    } catch {
      if (!mountedRef.current) return;
      stopStarsPolling();
      setStarsStatus("failed");
    }
  }

  async function handleStarsTopUp() {
    const amountStars = Math.floor(Number(starsAmount));
    if (!Number.isFinite(amountStars) || amountStars < 1 || amountStars > 100_000) {
      setStarsStatus("failed");
      return;
    }
    stopStarsPolling();
    starsPollAttempts.current = 0;
    setStarsStatus("creating");
    try {
      const res = await apiFetch("/api/wallet/topup", {
        method: "POST",
        body: { method: "stars", amountStars },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = normalizeStarsQuote(await res.json().catch(() => null));
      if (!data.invoiceUrl) throw new Error("missing invoiceUrl");
      if (!mountedRef.current) return;
      setStarsQuote(data);

      const opened = openTelegramInvoice(data.invoiceUrl, (status) => {
        if (!mountedRef.current) return;
        if (status === "paid") {
          setStarsStatus("confirming");
          stopStarsPolling();
          starsPollHandle.current = setInterval(() => checkStarsStatus(data.id), STARS_POLL_INTERVAL_MS);
        } else if (status === "cancelled") {
          setStarsStatus("idle");
        } else {
          // 'failed' -- Telegram couldn't process the payment. 'pending' shouldn't reach this
          // callback per Telegram's docs (it only fires once the sheet is dismissed with a
          // terminal status), but treat it the same as failed defensively rather than silently
          // leaving the UI stuck on "creating".
          setStarsStatus("failed");
        }
      });

      if (!opened) {
        // Outside Telegram's WebView (e.g. local dev in a plain browser) -- fall back to a plain
        // external link with no confirmation tracking, matching this file's header comment.
        window.open(data.invoiceUrl, "_blank", "noopener,noreferrer");
        setStarsStatus("idle");
      }
    } catch {
      if (!mountedRef.current) return;
      setStarsStatus("failed");
    }
  }

  async function handleWithdrawal() {
    const amountUsd = Number(withdrawAmount);
    if (
      !Number.isFinite(amountUsd) ||
      amountUsd <= 0 ||
      amountUsd > balanceUsd ||
      !withdrawDestination.trim()
    ) {
      setWithdrawState("error");
      return;
    }
    setWithdrawState("submitting");
    try {
      const res = await apiFetch("/api/wallet/withdrawals", {
        method: "POST",
        body: { amountUsd, method: withdrawMethod, destination: withdrawDestination.trim() },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setWithdrawState("submitted");
      setWithdrawAmount("");
      setWithdrawDestination("");
      void loadWallet(false);
      void loadWithdrawals();
    } catch {
      setWithdrawState("error");
    }
  }

  function withdrawalStatusLabel(status: string): string {
    switch (status) {
      case "approved":
        return strings.wallet.statusApproved;
      case "rejected":
        return strings.wallet.statusRejected;
      case "paid":
      case "completed":
        return strings.wallet.statusPaid;
      case "cancelled":
        return strings.wallet.statusCancelled;
      default:
        return strings.wallet.statusPending;
    }
  }

  const methods: Array<{ id: MethodId; title: string; description: string; external?: boolean }> = [
    { id: "manual", title: strings.wallet.manualTopUp, description: strings.wallet.manualTopUpDesc },
    { id: "stars", title: "Telegram Stars", description: strings.wallet.starsDesc, external: true },
  ];

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <div
        style={{
          background: "var(--gradient-hero)",
          border: "1px solid var(--hairline)",
          borderRadius: "var(--radius-card)",
          padding: "24px 16px",
          boxShadow: "var(--shadow-card)",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: 4,
        }}
      >
        <p style={{ fontSize: 12, color: "var(--text-secondary)", margin: 0 }}>{strings.wallet.balance}</p>
        {loading ? (
          <div className="skeleton" style={{ width: 160, height: 36, margin: "8px 0" }} role="status" aria-label={strings.wallet.loading} />
        ) : error ? (
          <ErrorState message={strings.wallet.loadError} onRetry={() => void loadWallet(true)} />
        ) : (
          <>
            <p style={{ fontFamily: "var(--font-heading)", fontSize: 36, fontWeight: 800, margin: 0, color: "var(--text-1)" }}>
              <Num>${balanceUsd.toFixed(2)}</Num>
            </p>
            <p style={{ fontSize: 13, color: "var(--text-muted)", margin: 0 }}>
              ≈ <Num>{balanceToman.toLocaleString()}</Num> {strings.wallet.toman}
            </p>
          </>
        )}
        <button className="btn-gold" onClick={() => { haptic("tap"); onTopUp?.(); }} style={{ marginTop: 12, padding: "0 28px", fontSize: 15 }}>
          {strings.wallet.topUp}
        </button>
      </div>

      <section>
        <SectionLabel>{strings.wallet.topUpMethod}</SectionLabel>
        <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 8 }}>
          {methods.map((method) => {
            const isStars = method.id === "stars";
            const starsBusy = isStars && (starsStatus === "creating" || starsStatus === "confirming");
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
                  onClick={() => {
                    if (isStars) {
                      if (!starsBusy) handleStarsTopUp();
                      return;
                    }
                    onSelectMethod?.(method.id as TopUpMethodId);
                  }}
                  disabled={starsBusy}
                  style={{
                    width: "100%",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    background: "var(--surface-2)",
                    border: "none",
                    padding: "12px 14px",
                    textAlign: "start",
                    opacity: starsBusy ? 0.6 : 1,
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
                {isStars && (
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 8,
                      padding: "10px 14px",
                      borderTop: "1px solid var(--border)",
                      fontSize: 12,
                      color: "var(--text-muted)",
                    }}
                  >
                    <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      {strings.wallet.starsAmountLabel}
                      <input
                        type="number"
                        min="1"
                        max="100000"
                        step="1"
                        value={starsAmount}
                        onChange={(e) => setStarsAmount(e.target.value)}
                        style={{
                          width: 90,
                          background: "var(--surface-1)",
                          border: "1px solid var(--border)",
                          borderRadius: "var(--radius-sm)",
                          padding: "6px 8px",
                          fontSize: 13,
                          color: "var(--text-primary)",
                        }}
                      />
                    </label>
                  </div>
                )}
                {isStars && starsQuote?.quotedAmountUsd != null && (
                  <div style={{ padding: "8px 14px", borderTop: "1px solid var(--border)", fontSize: 12, color: "var(--text-muted)" }}>
                    {strings.wallet.starsQuote}: <Num>${starsQuote.quotedAmountUsd.toFixed(2)}</Num>
                    {starsQuote.quotedRate != null && <> · <Num>{starsQuote.quotedRate}</Num></>}
                  </div>
                )}
                {isStars && starsStatus !== "idle" && (
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 8,
                      padding: "10px 14px",
                      borderTop: "1px solid var(--border)",
                      fontSize: 12,
                      color: starsStatus === "failed" ? "var(--text-primary)" : "var(--text-muted)",
                    }}
                  >
                    {starsStatus === "failed" ? (
                      <>
                        <IconAlertTriangle size={16} stroke={1.75} color="var(--text-primary)" />
                        <span style={{ flex: 1 }}>{strings.wallet.starsFailed}</span>
                        <button
                          onClick={handleStarsTopUp}
                          style={{
                            background: "none",
                            border: "1px solid var(--border)",
                            borderRadius: "var(--radius-sm)",
                            padding: "4px 10px",
                            fontSize: 12,
                            color: "var(--text-primary)",
                          }}
                        >
                          {strings.wallet.starsRetry}
                        </button>
                      </>
                    ) : (
                      <span>
                        {starsStatus === "creating" ? strings.wallet.starsPreparing : strings.wallet.starsConfirming}
                      </span>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      <section>
        <SectionLabel>{strings.wallet.withdrawTitle}</SectionLabel>
        <div
          style={{
            marginTop: 8,
            border: "1px solid var(--border)",
            borderRadius: "var(--radius-sm)",
            padding: 14,
            display: "flex",
            flexDirection: "column",
            gap: 10,
            background: "var(--surface-2)",
          }}
        >
          <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12, color: "var(--text-muted)" }}>
            {strings.wallet.withdrawalAmount}
            <input
              type="number"
              min="0"
              step="0.01"
              value={withdrawAmount}
              onChange={(e) => setWithdrawAmount(e.target.value)}
              style={walletInputStyle}
            />
          </label>
          <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12, color: "var(--text-muted)" }}>
            {strings.wallet.payoutMethod}
            <select
              value={withdrawMethod}
              onChange={(e) => setWithdrawMethod(e.target.value as typeof withdrawMethod)}
              style={walletInputStyle}
            >
              <option value="bank_transfer">{strings.wallet.methodBank}</option>
              <option value="crypto">{strings.wallet.methodCrypto}</option>
              <option value="other">{strings.wallet.methodOther}</option>
            </select>
          </label>
          <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12, color: "var(--text-muted)" }}>
            {strings.wallet.destination}
            <input
              type="text"
              value={withdrawDestination}
              onChange={(e) => setWithdrawDestination(e.target.value)}
              placeholder={strings.wallet.destinationHint}
              maxLength={300}
              style={walletInputStyle}
            />
          </label>
          {withdrawState === "submitted" && (
            <p style={{ fontSize: 13, color: "var(--text-success)", margin: 0 }}>{strings.wallet.withdrawalSubmitted}</p>
          )}
          {withdrawState === "error" && (
            <p style={{ fontSize: 13, color: "var(--text-primary)", margin: 0 }}>
              {Number(withdrawAmount) > balanceUsd || !withdrawDestination.trim()
                ? strings.wallet.invalidWithdrawal
                : strings.wallet.withdrawalFailed}
            </p>
          )}
          <button
            onClick={handleWithdrawal}
            disabled={withdrawState === "submitting" || loading || error}
            style={{
              background: "var(--accent)",
              color: "#3d2c05",
              border: "none",
              borderRadius: "var(--radius-sm)",
              padding: "10px 16px",
              fontSize: 14,
              fontWeight: 500,
              opacity: withdrawState === "submitting" ? 0.6 : 1,
            }}
          >
            {strings.wallet.requestWithdrawal}
          </button>
          <div>
            <p style={{ fontSize: 12, color: "var(--text-muted)", margin: "4px 0" }}>{strings.wallet.withdrawalsTitle}</p>
            {withdrawals.length === 0 ? (
              <p style={{ fontSize: 13, color: "var(--text-muted)", margin: 0 }}>{strings.wallet.noWithdrawals}</p>
            ) : (
              withdrawals.map((w) => (
                <div
                  key={w.id}
                  style={{ display: "flex", justifyContent: "space-between", fontSize: 13, padding: "6px 0" }}
                >
                  <span>
                    <Num>${w.amountUsd.toFixed(2)}</Num>
                  </span>
                  <span style={{ color: "var(--text-muted)" }}>{withdrawalStatusLabel(w.status)}</span>
                </div>
              ))
            )}
          </div>
        </div>
      </section>

      {topUps.length > 0 && (
        <section>
          <SectionLabel>{strings.wallet.topUpsTitle}</SectionLabel>
          <div style={{ marginTop: 8, border: "1px solid var(--border)", borderRadius: "var(--radius-sm)", padding: "6px 14px" }}>
            {topUps.slice(0, 10).map((t) => (
              <div key={t.id || `${t.method}-${t.createdAt}`} style={{ display: "flex", justifyContent: "space-between", fontSize: 13, padding: "6px 0" }}>
                <span>{t.method ?? "manual"}{t.amountUsd != null && <> · <Num>${t.amountUsd.toFixed(2)}</Num></>}</span>
                <span style={{ color: "var(--text-muted)" }}>{withdrawalStatusLabel(t.status === "confirmed" ? "approved" : t.status)}</span>
              </div>
            ))}
          </div>
        </section>
      )}

      {notifications.length > 0 && (
        <section>
          <SectionLabel>
            {strings.wallet.notificationsTitle}
            {notifications.some((n) => !n.read && !readNotificationIds.has(n.id)) &&
              ` · ${notifications.filter((n) => !n.read && !readNotificationIds.has(n.id)).length} ${strings.wallet.unreadWord}`}
          </SectionLabel>
          <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 8 }}>
            {notifications.slice(0, 10).map((n) => {
              const unread = !n.read && !readNotificationIds.has(n.id);
              return (
                <button
                  key={n.id}
                  onClick={() => {
                    haptic("tap");
                    setReadNotificationIds((prev) => {
                      const next = new Set(prev).add(n.id);
                      try {
                        localStorage.setItem("read-notifications", JSON.stringify([...next].slice(-100)));
                      } catch {
                        // Non-fatal.
                      }
                      return next;
                    });
                  }}
                  aria-label={`${n.title}${unread ? ` (${strings.wallet.unreadWord})` : ""}`}
                  style={{
                    display: "flex",
                    gap: 10,
                    textAlign: "start",
                    border: "1px solid var(--hairline)",
                    borderRadius: "var(--radius-card)",
                    padding: "12px 14px",
                    fontSize: 13,
                    background: unread ? "var(--gradient-hero)" : "var(--card)",
                    color: "var(--text-1)",
                    cursor: "pointer",
                    minHeight: 48,
                  }}
                >
                  <span style={{ position: "relative", color: "var(--gold)", flexShrink: 0, marginTop: 1 }}>
                    <IconBell size={18} />
                    {unread && (
                      <span style={{ position: "absolute", top: -2, insetInlineEnd: -2, width: 8, height: 8, borderRadius: "50%", background: "var(--coral)" }} />
                    )}
                  </span>
                  <span>
                    <span style={{ fontWeight: unread ? 700 : 500, display: "block" }}>{n.title}</span>
                    {n.body && <span style={{ color: "var(--text-2)", marginTop: 2, display: "block" }}>{n.body}</span>}
                    {unread && <span style={{ color: "var(--gold)", fontSize: 11, fontWeight: 600 }}>{strings.wallet.markRead}</span>}
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      )}

      <section>
        <SectionLabel>{strings.wallet.activityTitle}</SectionLabel>
        {loading ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 10 }} role="status" aria-label={strings.wallet.loading}>
            {[0, 1, 2].map((i) => (
              <div key={i} className="skeleton" style={{ height: 52 }} />
            ))}
          </div>
        ) : error ? (
          <div style={{ marginTop: 10 }}>
            <ErrorState message={strings.wallet.loadError} onRetry={() => void loadWallet(true)} />
          </div>
        ) : transactions.length === 0 ? (
          <div style={{ marginTop: 10 }}>
            <EmptyState icon={<IconWallet size={30} stroke={1.5} />} headline={strings.wallet.noTransactions} />
          </div>
        ) : (
          <ol style={{ listStyle: "none", margin: "12px 0 0", padding: 0, position: "relative" }}>
            <span aria-hidden="true" style={{ position: "absolute", insetInlineStart: 19, top: 8, bottom: 8, width: 2, background: "var(--hairline)", borderRadius: 2 }} />
            {[...transactions]
              .sort((a, b) => b.createdAt - a.createdAt)
              .map((tx) => {
                const credit = tx.amountUsd >= 0;
                const titleText = tx.itemTitle || txLabel(tx.type, strings.wallet.txType);
                const Icon = tx.type === "ticket_purchase" ? IconTicket : credit ? IconArrowDownLeft : IconArrowUpRight;
                return (
                  <li key={tx.id} className="screen-enter" style={{ display: "flex", gap: 12, alignItems: "center", padding: "9px 0", position: "relative" }}>
                    <span
                      style={{
                        width: 40,
                        height: 40,
                        borderRadius: "50%",
                        flexShrink: 0,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        background: credit ? "rgba(47,191,143,0.14)" : "var(--card)",
                        border: "1px solid var(--hairline)",
                        color: credit ? "var(--teal)" : "var(--gold)",
                        zIndex: 1,
                      }}
                    >
                      <Icon size={18} />
                    </span>
                    <span style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 2 }}>
                      <span style={{ fontSize: 14, fontWeight: 600, color: "var(--text-1)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {titleText}
                      </span>
                      <span style={{ fontSize: 12, color: "var(--text-2)" }}>
                        {tx.quantity !== undefined && (
                          <>
                            <Num>{tx.quantity}</Num> {tx.quantity > 1 ? strings.wallet.ticketsWord : strings.wallet.ticketWord} ·{" "}
                          </>
                        )}
                        <Num>{formatDate(tx.createdAt)}</Num>
                      </span>
                    </span>
                    <span style={{ fontSize: 14, fontWeight: 700, color: credit ? "var(--teal)" : "var(--text-1)" }}>
                      <Num>
                        {credit ? "+" : "−"}${Math.abs(tx.amountUsd).toFixed(2)}
                      </Num>
                    </span>
                  </li>
                );
              })}
          </ol>
        )}
      </section>
    </div>
  );
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  const style: CSSProperties = { fontSize: 13, color: "var(--text-secondary)", margin: 0 };
  return <p style={style}>{children}</p>;
}


const walletInputStyle: CSSProperties = {
  background: "var(--surface-1)",
  border: "1px solid var(--border)",
  borderRadius: "var(--radius-sm)",
  padding: "10px 12px",
  fontSize: 14,
  color: "var(--text-primary)",
};
