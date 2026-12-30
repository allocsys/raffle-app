// Screen 4 — Wallet (redesigned 27 Dec 2026): balance hero with quick
// actions, pending requests surfaced first, activity timeline as the body.
// Top-up and withdrawal are focused bottom-sheet flows, not inline forms
// stacked on one scroll (Joe's phone review of the previous layout).
//
// Top-up rails (26 Dec 2026 audit): manual top-up with receipt review and
// Telegram Stars. Withdrawals are manual too: POST/GET
// /api/wallet/withdrawals, reviewed by an admin before payout.
import { useState, useEffect, useRef, useCallback, type CSSProperties } from "react";
import {
  IconArrowDownLeft,
  IconArrowUpRight,
  IconBell,
  IconChevronDown,
  IconChevronRight,
  IconClock,
  IconExternalLink,
  IconAlertTriangle,
  IconCircleCheck,
  IconPlus,
  IconReceipt,
  IconRefresh,
  IconStar,
  IconTicket,
  IconWallet,
} from "@tabler/icons-react";
import { BottomSheet, EmptyState, ErrorState, SectionHeader } from "@/components/ui";
import { AmountSlider } from "@/components/AmountSlider";
import { haptic, openTelegramInvoice } from "@/lib/telegram";
import { useLanguage, Num, type Strings } from "@/lib/i18n";
import {
  ManualTopUpForm,
  RialTopUpForm,
  TonTopUpForm,
  type TopUpMethodId,
  type TopUpCompleteResult,
} from "@/screens/TopUpDetail";
import { apiFetch, newIdempotencyKey } from "@/lib/api";
import { limitExceededMessage } from "@/lib/limitMessage";
import {
  isQuoteExpired,
  normalizeNotificationsPage,
  normalizeStarsIndicativeQuote,
  normalizeStarsQuote,
  normalizeTopUps,
  parseLimitExceeded,
  type NotificationPayload,
  type StarsIndicativeQuote,
  type StarsQuote,
  type TopUpPayload,
} from "@/lib/contracts";
import { usePlatformRate, useStarsToUsdRate, useMinDepositUsd, useTonEnabled } from "@/lib/platformRate";
import {
  formatGrouped,
  isRialEntry,
  normalizeWithdrawals,
  parseAmountInput,
  pendingRequests,
  quoteUsdForToman,
  settledRequests,
  toWalletRequests,
  usdToToman,
  validateRialWithdrawal,
  validateStarsAmount,
  minDepositStars,
  validateWithdrawal,
  type WalletRequest,
  type Withdrawal,
} from "@/lib/wallet";

export { normalizeWithdrawals };
export type { Withdrawal };

interface WalletProps {
  /** Legacy route hooks; flows now run in sheets inside Wallet. Kept so
   *  App's wiring stays valid. */
  onTopUp?: () => void;
  onSelectMethod?: (methodId: TopUpMethodId) => void;
  onStarsComplete?: (result: TopUpCompleteResult) => void;
  /** Open this sheet on arrival (Profile's Add money / Take out). */
  initialSheet?: "topup" | "withdraw";
  onInitialSheetUsed?: () => void;
}

const STARS_POLL_INTERVAL_MS = 4000;
// Bounded polling: stop after ~2 minutes instead of spinning forever.
const STARS_POLL_MAX_ATTEMPTS = 30;
const STARS_PRESETS = [50, 100, 250, 500];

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
  | "topup_manual"
  | "referral_tier_bonus"
  | "referral_tier_clawback"
  | "withdrawal_hold"
  | "withdrawal_refund"
  | "admin_adjustment"
  | "escrow_hold"
  | "escrow_release"
  | "escrow_payout"
  | "sponsor_share"
  | "listing_fee";

interface Transaction {
  id: string;
  amountUsd: number;
  type: TxType;
  createdAt: number;
  itemTitle?: string;
  quantity?: number;
  // Rial entries (convert-at-deposit): original rial/toman amount and the
  // rate locked at submission; amountUsd is the credited/held USD.
  currency?: string;
  amountRial?: number;
  amountToman?: number;
  lockedRateTomanPerUsd?: number;
  lockedRate?: number;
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
    case "referral_tier_bonus":
      return txType.referralTierBonus;
    case "referral_tier_clawback":
      return txType.referralTierClawback;
    case "withdrawal_hold":
      return txType.withdrawalHold;
    case "withdrawal_refund":
      return txType.withdrawalRefund;
    case "admin_adjustment":
      return txType.adminAdjustment;
    case "escrow_hold":
      return txType.escrowHold;
    case "escrow_release":
      return txType.escrowRelease;
    case "escrow_payout":
      return txType.escrowPayout;
    case "sponsor_share":
      return txType.sponsorShare;
    case "listing_fee":
      return txType.listingFee;
    default:
      return type;
  }
}

// Pure digits + "/" punctuation — safe inside one <Num> isolate (see
// i18n.tsx's Num/Ltr notes: never mix a translated word with numbers).
function formatDate(ms: number): string {
  const d = new Date(ms);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}/${mm}/${dd}`;
}

type SheetKind = "topup" | "withdraw" | null;
type TopUpStep = "choose" | "manual" | "rial" | "ton" | "stars-amount" | "stars-quote" | "stars-confirming" | "stars-failed";
type WithdrawStep = "form" | "confirm" | "done";

// Module-level cache (same fix as My Tickets): tab unmounts on switch, so
// without this every open replayed skeletons and the layout jumped.
let walletCache: {
  balanceUsd: number;
  withdrawableUsd?: number;
  transactions: Transaction[];
  withdrawals: Withdrawal[];
  topUps: TopUpPayload[];
  notifications: NotificationPayload[];
  unreadCount: number;
} | null = null;

export function Wallet({ onStarsComplete, initialSheet, onInitialSheetUsed }: WalletProps) {
  const { strings, dir, language } = useLanguage();
  const usdToTomanRate = usePlatformRate();
  const starsMin = minDepositStars(useStarsToUsdRate(), useMinDepositUsd());
  const starsText = (text: string) => text.replace("{min}", formatGrouped(starsMin, language));
  const tonEnabled = useTonEnabled();
  const [balanceUsd, setBalanceUsd] = useState(walletCache?.balanceUsd ?? 0);
  const [withdrawableUsd, setWithdrawableUsd] = useState(walletCache?.withdrawableUsd ?? walletCache?.balanceUsd ?? 0);
  const [transactions, setTransactions] = useState<Transaction[]>(walletCache?.transactions ?? []);
  const [loading, setLoading] = useState(!walletCache);
  const [error, setError] = useState(false);
  const [withdrawals, setWithdrawals] = useState<Withdrawal[]>(walletCache?.withdrawals ?? []);
  const [topUps, setTopUps] = useState<TopUpPayload[]>(walletCache?.topUps ?? []);
  const [notifications, setNotifications] = useState<NotificationPayload[]>(walletCache?.notifications ?? []);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  // Server read-state (gap-fill contract): unreadCount + cursor paging.
  const [unreadCount, setUnreadCount] = useState(walletCache?.unreadCount ?? 0);
  const [notificationsCursor, setNotificationsCursor] = useState<string | null>(null);
  const [notificationsLoadingMore, setNotificationsLoadingMore] = useState(false);

  const [sheet, setSheet] = useState<SheetKind>(null);
  const [topUpStep, setTopUpStep] = useState<TopUpStep>("choose");
  const [starsAmount, setStarsAmount] = useState("100");
  const [starsQuote, setStarsQuote] = useState<StarsQuote | null>(null);
  const [starsIndicative, setStarsIndicative] = useState<StarsIndicativeQuote | null>(null);
  const [starsCreating, setStarsCreating] = useState(false);
  const [starsError, setStarsError] = useState<string | null>(null);
  const starsPollAttempts = useRef(0);
  const starsPollHandle = useRef<ReturnType<typeof setInterval> | null>(null);

  const [withdrawStep, setWithdrawStep] = useState<WithdrawStep>("form");
  const [withdrawAmount, setWithdrawAmount] = useState("");
  const [withdrawMethod, setWithdrawMethod] = useState<"bank_transfer" | "crypto" | "other">("bank_transfer");
  const [withdrawDestination, setWithdrawDestination] = useState("");
  const [withdrawError, setWithdrawError] = useState<string | null>(null);
  const [withdrawSubmitting, setWithdrawSubmitting] = useState(false);
  const [withdrawCurrency, setWithdrawCurrency] = useState<"USD" | "IRR">("USD");
  const [withdrawTomanAmount, setWithdrawTomanAmount] = useState("");
  const [withdrawResult, setWithdrawResult] = useState<Withdrawal | null>(null);
  // One idempotency key per rial-withdrawal attempt, reused on retry of the
  // same attempt (same pattern as ticket purchase in ItemDetail).
  const withdrawIdempotencyRef = useRef<{ signature: string; key: string } | null>(null);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (starsPollHandle.current) clearInterval(starsPollHandle.current);
    };
  }, []);

  const hasPendingRef = useRef(false);
  hasPendingRef.current =
    topUps.some((t) => t.status === "pending") || withdrawals.some((w) => w.status === "pending");

  const loadWallet = useCallback(async (initial: boolean) => {
    if (initial && !walletCache) {
      setLoading(true);
      setError(false);
    }
    try {
      const res = await apiFetch("/api/wallet");
      if (!res.ok) throw new Error(`Failed to load wallet (${res.status})`);
      const data = (await res.json()) as { balanceUsd: number; withdrawableUsd?: number; transactions: Transaction[] };
      if (!mountedRef.current) return;
      setBalanceUsd(data.balanceUsd);
      setWithdrawableUsd(data.withdrawableUsd ?? data.balanceUsd);
      setTransactions(data.transactions ?? []);
      walletCache = { ...(walletCache ?? { withdrawals: [], topUps: [], notifications: [], unreadCount: 0 }), balanceUsd: data.balanceUsd, withdrawableUsd: data.withdrawableUsd, transactions: data.transactions ?? [] };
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
      if (mountedRef.current) { const w = normalizeWithdrawals(data); setWithdrawals(w); if (walletCache) walletCache.withdrawals = w; }
    } catch {
      // Non-fatal: section just stays empty until the endpoint exists.
    }
  }, []);

  const loadTopUpsAndNotifications = useCallback(async () => {
    try {
      const [topUpRes, notifRes] = await Promise.all([
        apiFetch("/api/wallet/topup"),
        apiFetch("/api/wallet/notifications?limit=20"),
      ]);
      if (!mountedRef.current) return;
      if (topUpRes.ok) { const t = normalizeTopUps(await topUpRes.json().catch(() => null)); setTopUps(t); if (walletCache) walletCache.topUps = t; }
      if (notifRes.ok) {
        const page = normalizeNotificationsPage(await notifRes.json().catch(() => null));
        setNotifications(page.notifications);
        setUnreadCount(page.unreadCount);
        if (walletCache) { walletCache.notifications = page.notifications; walletCache.unreadCount = page.unreadCount; }
        setNotificationsCursor(page.nextCursor);
      }
    } catch {
      // Non-fatal sections.
    }
  }, []);

  const refreshAll = useCallback(() => {
    void loadWallet(false);
    void loadWithdrawals();
    void loadTopUpsAndNotifications();
  }, [loadWallet, loadWithdrawals, loadTopUpsAndNotifications]);

  useEffect(() => {
    void loadWallet(true);
    void loadWithdrawals();
    void loadTopUpsAndNotifications();
    // Poll each minute only while money is in flight; otherwise every 5th tick.
    let tick = 0;
    const interval = setInterval(() => {
      tick += 1;
      if (document.visibilityState !== "visible") return;
      if (hasPendingRef.current || tick % 5 === 0) refreshAll();
    }, 60_000);
    return () => clearInterval(interval);
  }, [loadWallet, loadWithdrawals, loadTopUpsAndNotifications, refreshAll]);


  async function markNotificationRead(id: string) {
    setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, read: true } : n)));
    setUnreadCount((c) => Math.max(0, c - 1));
    try {
      await apiFetch(`/api/wallet/notifications/${encodeURIComponent(id)}/read`, {
        method: "POST",
        body: {},
      });
    } catch {
      // Optimistic state stands until next refresh reconciles with server.
    }
  }

  async function markAllNotificationsRead() {
    haptic("tap");
    setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
    setUnreadCount(0);
    try {
      await apiFetch("/api/wallet/notifications/read-all", { method: "POST", body: {} });
    } catch {
      // See above.
    }
  }

  async function loadMoreNotifications() {
    if (!notificationsCursor || notificationsLoadingMore) return;
    setNotificationsLoadingMore(true);
    try {
      const res = await apiFetch(
        `/api/wallet/notifications?limit=20&cursor=${encodeURIComponent(notificationsCursor)}`,
      );
      if (!res.ok || !mountedRef.current) return;
      const page = normalizeNotificationsPage(await res.json().catch(() => null));
      setNotifications((prev) => {
        const seen = new Set(prev.map((n) => n.id));
        return [...prev, ...page.notifications.filter((n) => !seen.has(n.id))];
      });
      setUnreadCount(page.unreadCount);
      setNotificationsCursor(page.nextCursor);
    } catch {
      // Non-fatal.
    } finally {
      if (mountedRef.current) setNotificationsLoadingMore(false);
    }
  }

  // ---- Stars flow: amount -> quote (invoice created, USD shown) -> pay ----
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
      if (mountedRef.current) setTopUpStep("stars-failed");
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
        haptic("success");
        setSheet(null);
        refreshAll();
        onStarsComplete?.({
          amountUsd: data.amountUsd ?? starsQuote?.quotedAmountUsd ?? starsIndicative?.quotedAmountUsd ?? null,
          isFirstChargeBonus: Boolean(data.isFirstChargeBonus),
          bonusAmountUsd: data.bonusAmountUsd,
        });
      } else {
        setTopUpStep("stars-failed");
      }
    } catch {
      if (!mountedRef.current) return;
      stopStarsPolling();
      setTopUpStep("stars-failed");
    }
  }

  async function createStarsQuote() {
    const validated = validateStarsAmount(starsAmount);
    if (!validated.ok || validated.amountStars < starsMin) {
      setStarsError(starsText(strings.wallet.invalidStars));
      return;
    }
    setStarsError(null);
    setStarsCreating(true);
    try {
      // Quote-only: no invoice is created until the user confirms payment.
      const res = await apiFetch("/api/wallet/topup/stars/quote", {
        method: "POST",
        body: { amountStars: validated.amountStars },
      });
      if (!res.ok) {
        const limit = parseLimitExceeded(res.status, await res.json().catch(() => null));
        if (limit) {
          setStarsError(limitExceededMessage(limit, strings, language));
          return;
        }
        throw new Error(`HTTP ${res.status}`);
      }
      const data = normalizeStarsIndicativeQuote(await res.json().catch(() => null));
      if (!mountedRef.current) return;
      setStarsIndicative({ ...data, amountStars: data.amountStars || validated.amountStars });
      setTopUpStep("stars-quote");
    } catch {
      if (mountedRef.current) setStarsError(strings.wallet.starsFailed);
    } finally {
      if (mountedRef.current) setStarsCreating(false);
    }
  }

  async function confirmStarsPayment() {
    if (!starsIndicative || starsCreating) return;
    if (isQuoteExpired(starsIndicative)) {
      setStarsError(strings.wallet.starsQuoteExpired);
      return;
    }
    setStarsError(null);
    setStarsCreating(true);
    try {
      // Invoice is created only now, on confirm.
      const res = await apiFetch("/api/wallet/topup", {
        method: "POST",
        body: { method: "stars", amountStars: starsIndicative.amountStars },
      });
      if (!res.ok) {
        const limit = parseLimitExceeded(res.status, await res.json().catch(() => null));
        if (limit) {
          setStarsError(limitExceededMessage(limit, strings, language));
          return;
        }
        throw new Error(`HTTP ${res.status}`);
      }
      const data = normalizeStarsQuote(await res.json().catch(() => null));
      if (!data.invoiceUrl) throw new Error("missing invoiceUrl");
      if (!mountedRef.current) return;
      setStarsQuote(data);
      payStarsInvoice(data);
    } catch {
      if (mountedRef.current) setStarsError(strings.wallet.starsFailed);
    } finally {
      if (mountedRef.current) setStarsCreating(false);
    }
  }

  function payStarsInvoice(quote: StarsQuote) {
    const opened = openTelegramInvoice(quote.invoiceUrl, (status) => {
      if (!mountedRef.current) return;
      if (status === "paid") {
        setTopUpStep("stars-confirming");
        stopStarsPolling();
        starsPollAttempts.current = 0;
        starsPollHandle.current = setInterval(
          () => checkStarsStatus(quote.id),
          STARS_POLL_INTERVAL_MS,
        );
      } else if (status === "cancelled") {
        // Best effort: an uncancelled request still expires on its own.
        void apiFetch(`/api/wallet/topup/stars/${quote.id}/cancel`, { method: "POST" }).catch(
          () => undefined,
        );
        setStarsQuote(null);
        setTopUpStep("stars-amount");
      } else {
        setTopUpStep("stars-failed");
      }
    });
    if (!opened) {
      window.open(quote.invoiceUrl, "_blank", "noopener,noreferrer");
      setSheet(null);
    }
  }

  // ---- Withdraw flow: form -> confirm -> done (USD or rial payout) ----
  // Rial: amount entered in toman, USD held at the rate locked on submission
  // (convert-at-deposit rule); balance stays USD.
  function withdrawValidationError(error: "amount" | "balance" | "destination"): string {
    return error === "amount"
      ? withdrawCurrency === "IRR"
        ? strings.wallet.minRialWithdrawal
        : strings.wallet.amountRequired
      : error === "balance"
        ? strings.wallet.amountExceedsBalance
        : strings.wallet.destinationRequired;
  }

  function reviewWithdrawal() {
    const validated =
      withdrawCurrency === "IRR"
        ? validateRialWithdrawal({
            amountTomanRaw: withdrawTomanAmount,
            balanceUsd: withdrawableUsd,
            usdToTomanRate,
            destination: withdrawDestination,
          })
        : validateWithdrawal({
            amountRaw: withdrawAmount,
            balanceUsd: withdrawableUsd,
            destination: withdrawDestination,
          });
    if (!validated.ok) {
      setWithdrawError(withdrawValidationError(validated.error));
      return;
    }
    setWithdrawError(null);
    haptic("tap");
    setWithdrawStep("confirm");
  }

  async function submitWithdrawal() {
    const isRial = withdrawCurrency === "IRR";
    const rial = isRial
      ? validateRialWithdrawal({
          amountTomanRaw: withdrawTomanAmount,
          balanceUsd: withdrawableUsd,
          usdToTomanRate,
          destination: withdrawDestination,
        })
      : null;
    const usd = isRial
      ? null
      : validateWithdrawal({
          amountRaw: withdrawAmount,
          balanceUsd: withdrawableUsd,
          destination: withdrawDestination,
        });
    if ((rial && !rial.ok) || (usd && !usd.ok)) {
      setWithdrawStep("form");
      return;
    }
    setWithdrawSubmitting(true);
    setWithdrawError(null);
    try {
      const body =
        rial && rial.ok
          ? {
              currency: "IRR",
              amountRial: rial.amountRial,
              method: "irr",
              destination: withdrawDestination.trim(),
            }
          : {
              amountUsd: usd && usd.ok ? usd.amountUsd : 0,
              method: withdrawMethod,
              destination: withdrawDestination.trim(),
            };
      // Same request -> same key, even after going back to the form, so a retry
      // after a lost response cannot hold the money twice.
      const signature = JSON.stringify(body);
      if (withdrawIdempotencyRef.current?.signature !== signature) {
        withdrawIdempotencyRef.current = { signature, key: newIdempotencyKey() };
      }
      const res = await apiFetch("/api/wallet/withdrawals", {
        method: "POST",
        body: { ...body, idempotencyKey: withdrawIdempotencyRef.current.key },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json().catch(() => null);
      setWithdrawResult(normalizeWithdrawals(data)[0] ?? null);
      withdrawIdempotencyRef.current = null;
      haptic("success");
      setWithdrawStep("done");
      setWithdrawAmount("");
      setWithdrawTomanAmount("");
      setWithdrawDestination("");
      refreshAll();
    } catch {
      // Keep the idempotency key: retrying this attempt reuses it.
      setWithdrawError(strings.wallet.withdrawalFailed);
      setWithdrawStep("form");
    } finally {
      if (mountedRef.current) setWithdrawSubmitting(false);
    }
  }

  function statusLabel(status: string): string {
    switch (status.trim().toLowerCase()) {
      case "approved":
        return strings.wallet.statusApproved;
      case "rejected":
        return strings.wallet.statusRejected;
      case "paid":
      case "completed":
      case "confirmed":
        return strings.wallet.statusPaid;
      case "cancelled":
        return strings.wallet.statusCancelled;
      default:
        return strings.wallet.statusPending;
    }
  }

  function methodLabel(method?: string): string {
    switch (method) {
      case "bank_transfer":
        return strings.wallet.methodBank;
      case "crypto":
        return strings.wallet.methodCrypto;
      case "ton":
        return strings.wallet.methodTon;
      case "stars":
        return strings.wallet.methodStars;
      case "irr":
        return strings.wallet.rialTopUp;
      case "other":
        return strings.wallet.methodOther;
      default:
        return strings.wallet.manualTopUp;
    }
  }

  const requests = toWalletRequests(topUps, withdrawals);
  const pending = pendingRequests(requests);
  const settled = settledRequests(requests).slice(0, 10);
  const withdrawDisabled = loading || error || balanceUsd <= 0;
  const chevron = dir === "rtl" ? { transform: "scaleX(-1)" } : undefined;

  function openTopUp() {
    haptic("tap");
    setTopUpStep("choose");
    setStarsError(null);
    setSheet("topup");
  }
  function openWithdraw() {
    haptic("tap");
    setWithdrawStep("form");
    setWithdrawError(null);
    setWithdrawResult(null);
    setSheet("withdraw");
  }

  useEffect(() => {
    if (!initialSheet || loading) return;
    if (initialSheet === "topup") openTopUp();
    else if (!withdrawDisabled) openWithdraw();
    onInitialSheetUsed?.();
  }, [initialSheet, loading]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      {/* Balance hero + quick actions */}
      <div
        style={{
          background: "var(--gradient-hero)",
          border: "1px solid var(--hairline)",
          borderRadius: "var(--radius-card)",
          padding: "22px 18px 18px",
          boxShadow: "var(--shadow-card)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <p style={{ fontSize: 12, color: "var(--text-2)", margin: 0, fontWeight: 600 }}>
            {strings.wallet.balance}
          </p>
          <button
            onClick={() => {
              haptic("tap");
              refreshAll();
            }}
            aria-label={strings.wallet.refreshWord}
            style={iconBtnStyle}
          >
            <IconRefresh size={18} />
          </button>
        </div>
        {loading ? (
          <div
            className="skeleton"
            style={{ width: 170, height: 40, margin: "10px 0" }}
            role="status"
            aria-label={strings.wallet.loading}
          />
        ) : error ? (
          <div style={{ display: "flex", alignItems: "center", gap: 10, margin: "12px 0" }}>
            <IconAlertTriangle size={20} color="var(--coral-text)" />
            <p style={{ fontSize: 13, color: "var(--text-1)", margin: 0, flex: 1 }}>
              {strings.wallet.loadError}
            </p>
            <button className="btn-ghost" onClick={() => void loadWallet(true)}>
              {strings.common.retry}
            </button>
          </div>
        ) : (
          <>
            <p
              style={{
                fontFamily: "var(--font-heading)",
                fontSize: 40,
                fontWeight: 800,
                margin: "2px 0 0",
                color: "var(--text-1)",
                lineHeight: 1.1,
              }}
            >
              <Num>${balanceUsd.toFixed(2)}</Num>
            </p>
            <p style={{ fontSize: 13, color: "var(--text-2)", margin: "4px 0 0" }}>
              ≈ {formatGrouped(usdToToman(balanceUsd, usdToTomanRate), language)}{" "}
              {strings.wallet.toman}
            </p>
          </>
        )}
        <div style={{ display: "flex", gap: 10, marginTop: 16 }}>
          <button
            className="btn-gold"
            onClick={openTopUp}
            style={{ flex: 1, display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 6, fontSize: 15 }}
          >
            <IconPlus size={18} /> {strings.wallet.topUp}
          </button>
          <button
            className="btn-ghost"
            onClick={openWithdraw}
            disabled={withdrawDisabled}
            aria-describedby={balanceUsd <= 0 && !loading && !error ? "withdraw-zero-reason" : undefined}
            style={{
              flex: 1,
              minHeight: 48,
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              gap: 6,
              fontSize: 15,
              opacity: withdrawDisabled ? 0.55 : 1,
            }}
          >
            <IconArrowUpRight size={18} /> {strings.wallet.withdrawTitle}
          </button>
        </div>
        {balanceUsd <= 0 && !loading && !error && (
          <p id="withdraw-zero-reason" style={{ fontSize: 12, color: "var(--text-2)", margin: "10px 0 0", textAlign: "center" }}>
            {strings.wallet.withdrawZeroReason}
          </p>
        )}
      </div>

      {/* Pending first */}
      {pending.length > 0 && (
        <section aria-label={strings.wallet.pendingTitle}>
          <SectionHeader>{strings.wallet.pendingTitle}</SectionHeader>
          <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 10 }}>
            {pending.map((r) => (
              <RequestRow key={`${r.kind}-${r.id}`} request={r} strings={strings} statusLabel={statusLabel} methodLabel={methodLabel} />
            ))}
          </div>
        </section>
      )}

      {/* Notifications entry */}
      {notifications.length > 0 && (
        <section>
          <button
            onClick={() => {
              haptic("tap");
              setNotificationsOpen((v) => !v);
            }}
            aria-expanded={notificationsOpen}
            style={{
              width: "100%",
              minHeight: 52,
              display: "flex",
              alignItems: "center",
              gap: 10,
              background: "var(--card)",
              border: "1px solid var(--hairline)",
              borderRadius: "var(--radius-card)",
              padding: "10px 14px",
              color: "var(--text-1)",
              cursor: "pointer",
              textAlign: "start",
            }}
          >
            <span style={{ position: "relative", color: "var(--gold-text)", display: "flex" }}>
              <IconBell size={20} />
              {unreadCount > 0 && (
                <span
                  style={{
                    position: "absolute",
                    top: -4,
                    insetInlineEnd: -6,
                    minWidth: 16,
                    height: 16,
                    padding: "0 4px",
                    borderRadius: 100,
                    background: "var(--coral)",
                    color: "#2b0d04",
                    fontSize: 10,
                    fontWeight: 800,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <Num>{unreadCount}</Num>
                </span>
              )}
            </span>
            <span style={{ flex: 1, fontSize: 14, fontWeight: 600 }}>
              {strings.wallet.notificationsTitle}
            </span>
            <IconChevronDown
              size={18}
              color="var(--text-2)"
              style={{ transform: notificationsOpen ? "rotate(180deg)" : undefined, transition: "transform 0.15s ease" }}
            />
          </button>
          {notificationsOpen && (
            <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 8 }}>
              {unreadCount > 0 && (
                <button
                  className="btn-ghost"
                  onClick={() => void markAllNotificationsRead()}
                  style={{ alignSelf: "flex-end", minHeight: 44 }}
                >
                  {strings.wallet.markAllRead}
                </button>
              )}
              {notifications.map((n) => {
                const unread = !n.read;
                return (
                  <button
                    key={n.id}
                    onClick={() => {
                      haptic("tap");
                      if (unread) void markNotificationRead(n.id);
                    }}
                    aria-label={`${n.title || strings.wallet.notificationFallback}${unread ? ` (${strings.wallet.unreadWord})` : ""}`}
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
                    <span style={{ color: "var(--gold-text)", flexShrink: 0, marginTop: 1 }}>
                      <IconBell size={18} />
                    </span>
                    <span>
                      <span style={{ fontWeight: unread ? 700 : 500, display: "block" }}>{n.title || strings.wallet.notificationFallback}</span>
                      {n.body && (
                        <span style={{ color: "var(--text-2)", marginTop: 2, display: "block" }}>{n.body}</span>
                      )}
                      {unread && (
                        <span style={{ color: "var(--gold-text)", fontSize: 11, fontWeight: 600 }}>
                          {strings.wallet.markRead}
                        </span>
                      )}
                    </span>
                  </button>
                );
              })}
              {notificationsCursor && (
                <button
                  className="btn-ghost"
                  onClick={() => void loadMoreNotifications()}
                  disabled={notificationsLoadingMore}
                  style={{ minHeight: 44 }}
                >
                  {strings.wallet.loadMore}
                </button>
              )}
            </div>
          )}
        </section>
      )}

      {/* Activity timeline */}
      <section>
        <SectionHeader>{strings.wallet.activityTitle}</SectionHeader>
        {loading ? (
          <div
            style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 10 }}
            role="status"
            aria-label={strings.wallet.loading}
          >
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
            <EmptyState
              icon={<IconWallet size={30} stroke={1.5} />}
              headline={strings.wallet.noTransactions}
              body={strings.wallet.activityEmptyBody}
              actionLabel={strings.wallet.topUp}
              onAction={openTopUp}
            />
          </div>
        ) : (
          <ol style={{ listStyle: "none", margin: "12px 0 0", padding: 0, position: "relative" }}>
            <span
              aria-hidden="true"
              style={{
                position: "absolute",
                insetInlineStart: 19,
                top: 8,
                bottom: 8,
                width: 2,
                background: "var(--hairline)",
                borderRadius: 2,
              }}
            />
            {[...transactions]
              .sort((a, b) => b.createdAt - a.createdAt)
              .map((tx) => {
                const credit = tx.amountUsd >= 0;
                const titleText = tx.itemTitle || txLabel(tx.type, strings.wallet.txType);
                const Icon =
                  tx.type === "ticket_purchase" ? IconTicket : credit ? IconArrowDownLeft : IconArrowUpRight;
                return (
                  <li
                    key={tx.id}
                    className="screen-enter"
                    style={{ display: "flex", gap: 12, alignItems: "center", padding: "9px 0", position: "relative" }}
                  >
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
                        color: credit ? "var(--teal-text)" : "var(--gold-text)",
                        zIndex: 1,
                      }}
                    >
                      <Icon size={18} />
                    </span>
                    <span style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 2 }}>
                      <span
                        style={{
                          fontSize: 14,
                          fontWeight: 600,
                          color: "var(--text-1)",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {titleText}
                      </span>
                      <span style={{ fontSize: 12, color: "var(--text-2)" }}>
                        {tx.quantity !== undefined && (
                          <>
                            <Num>{tx.quantity}</Num>{" "}
                            {tx.quantity > 1 ? strings.wallet.ticketsWord : strings.wallet.ticketWord} ·{" "}
                          </>
                        )}
                        <Num>{formatDate(tx.createdAt)}</Num>
                        {isRialEntry(tx) && (tx.amountToman != null || tx.amountRial != null) && (
                          <>
                            {" · "}
                            {formatGrouped(tx.amountToman ?? (tx.amountRial ?? 0) / 10, language)}{" "}
                            {strings.wallet.toman}
                            {(tx.lockedRateTomanPerUsd ?? tx.lockedRate) != null && (
                              <>
                                {" · "}
                                {strings.wallet.lockedRateWord}{" "}
                                <Num>
                                  1 USD ={" "}
                                  {formatGrouped(tx.lockedRateTomanPerUsd ?? tx.lockedRate ?? 0, "en")}
                                </Num>
                              </>
                            )}
                          </>
                        )}
                      </span>
                    </span>
                    <span style={{ fontSize: 14, fontWeight: 700, color: credit ? "var(--teal-text)" : "var(--text-1)" }}>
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

      {/* Settled request history */}
      {settled.length > 0 && (
        <section aria-label={strings.wallet.requestsTitle}>
          <SectionHeader>{strings.wallet.requestsTitle}</SectionHeader>
          <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 10 }}>
            {settled.map((r) => (
              <RequestRow key={`${r.kind}-${r.id}`} request={r} strings={strings} statusLabel={statusLabel} methodLabel={methodLabel} />
            ))}
          </div>
        </section>
      )}

      {/* Top-up sheet */}
      {sheet === "topup" && (
        <BottomSheet
          title={strings.wallet.topUp}
          closeLabel={strings.wallet.closeWord}
          onClose={() => setSheet(null)}
        >
          {topUpStep === "choose" && (
            <>
              <p style={{ fontSize: 14, color: "var(--text-2)", margin: 0 }}>
                {strings.wallet.chooseTopUpMethod}
              </p>
              <MethodCard
                icon={<IconReceipt size={22} />}
                title={strings.wallet.usdManualTopUp}
                description={strings.wallet.manualTopUpDesc}
                chevronStyle={chevron}
                onClick={() => {
                  haptic("tap");
                  setTopUpStep("manual");
                }}
              />
              <MethodCard
                icon={<IconWallet size={22} />}
                title={strings.wallet.rialTopUp}
                description={strings.wallet.rialTopUpDesc}
                chevronStyle={chevron}
                onClick={() => {
                  haptic("tap");
                  setTopUpStep("rial");
                }}
              />
              <MethodCard
                icon={<IconStar size={22} />}
                title={strings.wallet.methodStars}
                description={strings.wallet.starsDesc}
                external
                chevronStyle={chevron}
                onClick={() => {
                  haptic("tap");
                  setStarsError(null);
                  // Keep the prefilled amount at or above the minimum.
                  setStarsAmount((v) => (Number(v) < starsMin ? String(starsMin) : v));
                  setTopUpStep("stars-amount");
                }}
              />
              {tonEnabled && (
                <MethodCard
                  icon={<IconWallet size={22} />}
                  title={strings.wallet.methodTon}
                  description={strings.wallet.tonDesc}
                  chevronStyle={chevron}
                  onClick={() => {
                    haptic("tap");
                    setTopUpStep("ton");
                  }}
                />
              )}
            </>
          )}

          {topUpStep === "manual" && (
            <>
              <BackButton label={strings.wallet.backWord} dir={dir} onClick={() => setTopUpStep("choose")} />
              <ManualTopUpForm
                onSubmitted={refreshAll}
                onDone={() => setSheet(null)}
                doneLabel={strings.wallet.doneWord}
              />
            </>
          )}

          {topUpStep === "rial" && (
            <>
              <BackButton label={strings.wallet.backWord} dir={dir} onClick={() => setTopUpStep("choose")} />
              <RialTopUpForm
                onSubmitted={refreshAll}
                onDone={() => setSheet(null)}
                doneLabel={strings.wallet.doneWord}
              />
            </>
          )}

          {topUpStep === "ton" && (
            <>
              <BackButton label={strings.wallet.backWord} dir={dir} onClick={() => setTopUpStep("choose")} />
              <TonTopUpForm onSubmitted={refreshAll} />
            </>
          )}

          {topUpStep === "stars-amount" && (
            <>
              <BackButton label={strings.wallet.backWord} dir={dir} onClick={() => setTopUpStep("choose")} />
              <div style={fieldWrap}>
                <label htmlFor="stars-amount" style={fieldLabel}>
                  {strings.wallet.starsAmountLabel}
                </label>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  {[starsMin, ...STARS_PRESETS.filter((p) => p > starsMin)].slice(0, 4).map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      className="chip"
                      data-active={starsAmount === String(preset)}
                      style={{ minHeight: 44 }}
                      onClick={() => {
                        haptic("select");
                        setStarsAmount(String(preset));
                      }}
                    >
                      <Num>{preset}</Num> ★
                    </button>
                  ))}
                </div>
                <input
                  id="stars-amount"
                  type="number"
                  min={starsMin}
                  max="100000"
                  step="1"
                  inputMode="numeric"
                  value={starsAmount}
                  onChange={(e) => setStarsAmount(e.target.value)}
                  style={inputStyle}
                />
                <span style={{ fontSize: 12, color: "var(--text-2)" }}>{starsText(strings.wallet.starsAmountHint)}</span>
              </div>
              {starsError && <InlineError message={starsError} />}
              <button
                className="btn-gold"
                onClick={createStarsQuote}
                disabled={starsCreating}
                style={{ width: "100%", fontSize: 15 }}
              >
                {starsCreating ? strings.wallet.starsPreparing : strings.wallet.continueWord}
              </button>
            </>
          )}

          {topUpStep === "stars-quote" && starsIndicative && (
            <>
              <div
                style={{
                  background: "var(--surface-1)",
                  border: "1px solid var(--hairline)",
                  borderRadius: "var(--radius-card)",
                  padding: 18,
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  gap: 4,
                  textAlign: "center",
                }}
              >
                <IconStar size={28} color="var(--gold-text)" />
                <p style={{ fontFamily: "var(--font-heading)", fontSize: 26, fontWeight: 800, margin: 0, color: "var(--text-1)" }}>
                  <Num>{starsIndicative.amountStars}</Num> ★
                </p>
                {starsIndicative.quotedAmountUsd != null && (
                  <p style={{ fontSize: 14, color: "var(--text-2)", margin: 0 }}>
                    {strings.wallet.starsQuote}:{" "}
                    <Num>${starsIndicative.quotedAmountUsd.toFixed(2)}</Num>
                    {starsIndicative.starsToUsdRate != null && (
                      <>
                        {" "}· <Num>{starsIndicative.starsToUsdRate}</Num>
                      </>
                    )}
                  </p>
                )}
                <p style={{ fontSize: 12, color: "var(--text-2)", margin: 0, lineHeight: 1.5 }}>
                  {strings.wallet.starsIndicative}
                </p>
                {isQuoteExpired(starsIndicative) && (
                  <p role="alert" style={{ fontSize: 13, color: "var(--coral-text)", margin: 0 }}>
                    {strings.wallet.starsQuoteExpired}
                  </p>
                )}
              </div>
              {starsError && <InlineError message={starsError} />}
              {isQuoteExpired(starsIndicative) ? (
                <button
                  className="btn-gold"
                  onClick={createStarsQuote}
                  disabled={starsCreating}
                  style={{ width: "100%", fontSize: 15 }}
                >
                  {starsCreating ? strings.wallet.starsPreparing : strings.wallet.starsRequote}
                </button>
              ) : (
                <button
                  className="btn-gold"
                  onClick={confirmStarsPayment}
                  disabled={starsCreating}
                  style={{ width: "100%", fontSize: 15 }}
                >
                  {starsCreating ? strings.wallet.starsPreparing : strings.wallet.starsPay}
                </button>
              )}
              <button
                className="btn-ghost"
                onClick={() => setTopUpStep("stars-amount")}
                style={{ width: "100%" }}
              >
                {strings.wallet.editWord}
              </button>
            </>
          )}

          {topUpStep === "stars-confirming" && (
            <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 12, padding: "18px 0", textAlign: "center" }}>
              <div className="skeleton" style={{ width: 56, height: 56, borderRadius: "50%" }} role="status" aria-label={strings.wallet.starsConfirming} />
              <p style={{ fontSize: 14, color: "var(--text-1)", margin: 0 }}>{strings.wallet.starsConfirming}</p>
            </div>
          )}

          {topUpStep === "stars-failed" && (
            <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 12, padding: "12px 0", textAlign: "center" }}>
              <IconAlertTriangle size={32} color="var(--coral-text)" />
              <p style={{ fontSize: 14, color: "var(--text-1)", margin: 0 }}>{strings.wallet.starsFailed}</p>
              <button className="btn-gold" onClick={() => setTopUpStep("stars-amount")} style={{ padding: "0 28px" }}>
                {strings.wallet.starsRetry}
              </button>
            </div>
          )}
        </BottomSheet>
      )}

      {/* Withdraw sheet */}
      {sheet === "withdraw" && (
        <BottomSheet
          title={strings.wallet.withdrawTitle}
          closeLabel={strings.wallet.closeWord}
          onClose={() => setSheet(null)}
        >
          {withdrawStep === "form" && (
            <>
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  background: "var(--surface-1)",
                  border: "1px solid var(--hairline)",
                  borderRadius: "var(--radius-sm)",
                  padding: "12px 14px",
                  fontSize: 13,
                  color: "var(--text-2)",
                }}
              >
                <span>{strings.wallet.availableWord}</span>
                <span style={{ fontWeight: 700, color: "var(--text-1)" }}>
                  <Num>${withdrawableUsd.toFixed(2)}</Num> ·{" "}
                  {formatGrouped(usdToToman(withdrawableUsd, usdToTomanRate), language)} {strings.wallet.toman}
                </span>
              </div>
              {withdrawableUsd < balanceUsd && (
                <p style={{ fontSize: 12, color: "var(--text-2)", margin: 0 }}>{strings.wallet.bonusLocked}</p>
              )}
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <span style={fieldLabel}>{strings.wallet.withdrawCurrencyLabel}</span>
                <div style={{ display: "flex", gap: 8 }} role="group" aria-label={strings.wallet.withdrawCurrencyLabel}>
                  {(
                    [
                      ["USD", strings.wallet.usdLabel],
                      ["IRR", strings.wallet.rialTopUp],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      aria-pressed={withdrawCurrency === id}
                      onClick={() => {
                        haptic("select");
                        setWithdrawCurrency(id);
                        setWithdrawError(null);
                      }}
                      style={{
                        flex: 1,
                        minHeight: 48,
                        padding: "8px 4px",
                        borderRadius: "var(--radius-sm)",
                        border: `1px solid ${withdrawCurrency === id ? "var(--gold)" : "var(--hairline)"}`,
                        background: withdrawCurrency === id ? "var(--bg-accent)" : "var(--surface-1)",
                        color: withdrawCurrency === id ? "var(--gold-text)" : "var(--text-2)",
                        fontSize: 13,
                        fontWeight: 600,
                        cursor: "pointer",
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              {withdrawCurrency === "IRR" ? (
                <div style={fieldWrap}>
                  <label htmlFor="withdraw-amount-toman" style={fieldLabel}>
                    {strings.wallet.rialAmountTomanLabel}
                  </label>
                  <AmountSlider
                    ariaLabel={strings.wallet.rialAmountTomanLabel}
                    value={Math.floor(parseAmountInput(withdrawTomanAmount))}
                    min={1_000_000}
                    max={Math.max(1_000_000, Math.floor(withdrawableUsd * usdToTomanRate))}
                    step={100_000}
                    log
                    disabled={withdrawableUsd * usdToTomanRate < 1_000_000}
                    format={(n) => `${formatGrouped(n, language)} ${strings.wallet.toman}`}
                    onChange={(n) => { setWithdrawTomanAmount(String(n)); setWithdrawError(null); }}
                  />
                  <div style={{ display: "flex", gap: 8 }}>
                    <input
                      id="withdraw-amount-toman"
                      type="text"
                      inputMode="numeric"
                      value={withdrawTomanAmount}
                      onChange={(e) => setWithdrawTomanAmount(e.target.value)}
                      style={{ ...inputStyle, flex: 1 }}
                    />
                    <button
                      type="button"
                      className="chip"
                      style={{ minHeight: 48 }}
                      onClick={() => {
                        haptic("select");
                        setWithdrawTomanAmount(String(Math.floor(withdrawableUsd * usdToTomanRate)));
                      }}
                    >
                      {strings.wallet.maxWord}
                    </button>
                  </div>
                  {Math.floor(parseAmountInput(withdrawTomanAmount)) > 0 && (
                    <span style={{ fontSize: 13, color: "var(--text-2)", lineHeight: 1.6 }}>
                      {strings.wallet.rialPayoutWord}:{" "}
                      {formatGrouped(
                        Math.floor(parseAmountInput(withdrawTomanAmount)),
                        language,
                      )}{" "}
                      {strings.wallet.toman}
                      <br />
                      {strings.wallet.usdHeldWord}:{" "}
                      <Num>
                        $
                        {quoteUsdForToman(
                          Math.floor(parseAmountInput(withdrawTomanAmount)),
                          usdToTomanRate,
                        ).toFixed(2)}
                      </Num>{" "}
                      · {strings.wallet.currentRateWord}:{" "}
                      <Num>1 USD = {formatGrouped(usdToTomanRate, "en")}</Num>{" "}
                      {strings.wallet.toman}
                    </span>
                  )}
                  <span style={{ fontSize: 12, color: "var(--text-2)", lineHeight: 1.5 }}>
                    {strings.wallet.rateLockedNote}
                  </span>
                </div>
              ) : (
              <div style={fieldWrap}>
                <label htmlFor="withdraw-amount" style={fieldLabel}>
                  {strings.wallet.withdrawalAmount}
                </label>
                <AmountSlider
                  ariaLabel={strings.wallet.withdrawalAmount}
                  value={Number(withdrawAmount)}
                  min={10}
                  max={Math.max(10, Math.floor(withdrawableUsd))}
                  step={1}
                  disabled={withdrawableUsd < 10}
                  format={(n) => `$${formatGrouped(n, language)}`}
                  onChange={(n) => { setWithdrawAmount(String(n)); setWithdrawError(null); }}
                />
                <div style={{ display: "flex", gap: 8 }}>
                  <input
                    id="withdraw-amount"
                    type="number"
                    min="10"
                    step="0.01"
                    inputMode="decimal"
                    value={withdrawAmount}
                    onChange={(e) => setWithdrawAmount(e.target.value)}
                    style={{ ...inputStyle, flex: 1 }}
                  />
                  <button
                    type="button"
                    className="chip"
                    style={{ minHeight: 48 }}
                    onClick={() => {
                      haptic("select");
                      setWithdrawAmount(withdrawableUsd.toFixed(2));
                    }}
                  >
                    {strings.wallet.maxWord}
                  </button>
                </div>
                {Number(withdrawAmount) > 0 && Number.isFinite(Number(withdrawAmount)) && (
                  <span style={{ fontSize: 12, color: "var(--text-2)" }}>
                    ≈ {formatGrouped(usdToToman(parseAmountInput(withdrawAmount) || 0, usdToTomanRate), language)}{" "}
                    {strings.wallet.toman}
                  </span>
                )}
              </div>
              )}
              {withdrawCurrency === "USD" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <span style={fieldLabel}>{strings.wallet.payoutMethod}</span>
                <div style={{ display: "flex", gap: 8 }} role="group" aria-label={strings.wallet.payoutMethod}>
                  {(
                    [
                      ["bank_transfer", strings.wallet.methodBank],
                      ["crypto", strings.wallet.methodCrypto],
                      ["other", strings.wallet.methodOther],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      aria-pressed={withdrawMethod === id}
                      onClick={() => {
                        haptic("select");
                        setWithdrawMethod(id);
                      }}
                      style={{
                        flex: 1,
                        minHeight: 48,
                        padding: "8px 4px",
                        borderRadius: "var(--radius-sm)",
                        border: `1px solid ${withdrawMethod === id ? "var(--gold)" : "var(--hairline)"}`,
                        background: withdrawMethod === id ? "var(--bg-accent)" : "var(--surface-1)",
                        color: withdrawMethod === id ? "var(--gold-text)" : "var(--text-2)",
                        fontSize: 13,
                        fontWeight: 600,
                        cursor: "pointer",
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              )}
              <label style={fieldWrap}>
                <span style={fieldLabel}>{strings.wallet.destination}</span>
                <input
                  type="text"
                  value={withdrawDestination}
                  onChange={(e) => setWithdrawDestination(e.target.value)}
                  placeholder={
                    withdrawCurrency === "IRR"
                      ? strings.wallet.rialDestinationHint
                      : strings.wallet.destinationHint
                  }
                  maxLength={300}
                  style={inputStyle}
                />
              </label>
              {withdrawError && <InlineError message={withdrawError} />}
              <button className="btn-gold" onClick={reviewWithdrawal} style={{ width: "100%", fontSize: 15 }}>
                {strings.wallet.continueWord}
              </button>
            </>
          )}

          {withdrawStep === "confirm" && (
            <>
              <p style={{ fontSize: 14, fontWeight: 700, color: "var(--text-1)", margin: 0 }}>
                {strings.wallet.withdrawConfirmTitle}
              </p>
              <dl
                style={{
                  margin: 0,
                  background: "var(--surface-1)",
                  border: "1px solid var(--hairline)",
                  borderRadius: "var(--radius-card)",
                  padding: "6px 16px",
                  display: "flex",
                  flexDirection: "column",
                }}
              >
                {withdrawCurrency === "IRR" ? (
                  <>
                    <SummaryRow label={strings.wallet.rialAmountTomanLabel}>
                      {formatGrouped(Math.floor(parseAmountInput(withdrawTomanAmount) || 0), language)}{" "}
                      {strings.wallet.toman}
                    </SummaryRow>
                    <SummaryRow label={strings.wallet.rialPayoutWord}>
                      {formatGrouped(
                        Math.floor(parseAmountInput(withdrawTomanAmount) || 0),
                        language,
                      )}{" "}
                      {strings.wallet.toman}
                    </SummaryRow>
                    <SummaryRow label={strings.wallet.lockedRateWord}>
                      <Num>1 USD = {formatGrouped(usdToTomanRate, "en")}</Num>{" "}
                      {strings.wallet.toman}
                    </SummaryRow>
                    <SummaryRow label={strings.wallet.usdHeldWord}>
                      <Num>
                        $
                        {quoteUsdForToman(
                          Math.floor(parseAmountInput(withdrawTomanAmount) || 0),
                          usdToTomanRate,
                        ).toFixed(2)}
                      </Num>
                    </SummaryRow>
                  </>
                ) : (
                  <>
                    <SummaryRow label={strings.wallet.withdrawalAmount}>
                      <Num>${(parseAmountInput(withdrawAmount) || 0).toFixed(2)}</Num> ·{" "}
                      {formatGrouped(usdToToman(parseAmountInput(withdrawAmount) || 0, usdToTomanRate), language)}{" "}
                      {strings.wallet.toman}
                    </SummaryRow>
                    <SummaryRow label={strings.wallet.payoutMethod}>
                      {withdrawMethod === "bank_transfer"
                        ? strings.wallet.methodBank
                        : withdrawMethod === "crypto"
                          ? strings.wallet.methodCrypto
                          : strings.wallet.methodOther}
                    </SummaryRow>
                  </>
                )}
                <SummaryRow label={strings.wallet.destination} last>
                  <span style={{ wordBreak: "break-all" }}>{withdrawDestination.trim()}</span>
                </SummaryRow>
              </dl>
              <p style={{ fontSize: 12, color: "var(--text-2)", margin: 0, lineHeight: 1.5 }}>
                {strings.wallet.withdrawReviewNote}
              </p>
              {withdrawError && <InlineError message={withdrawError} />}
              <button
                className="btn-gold"
                onClick={submitWithdrawal}
                disabled={withdrawSubmitting}
                style={{ width: "100%", fontSize: 15 }}
              >
                {withdrawSubmitting ? strings.topup.submitting : strings.wallet.confirmWord}
              </button>
              <button
                className="btn-ghost"
                onClick={() => setWithdrawStep("form")}
                disabled={withdrawSubmitting}
                style={{ width: "100%" }}
              >
                {strings.wallet.editWord}
              </button>
            </>
          )}

          {withdrawStep === "done" && (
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
              <span style={{ fontSize: 15, fontWeight: 700, color: "var(--text-1)" }}>
                {strings.wallet.withdrawalSubmitted}
              </span>
              {withdrawResult && isRialEntry(withdrawResult) && (
                <span style={{ fontSize: 13, color: "var(--text-2)", lineHeight: 1.6 }}>
                  {withdrawResult.amountToman != null && (
                    <>
                      {formatGrouped(withdrawResult.amountToman, language)} {strings.wallet.toman}
                      <br />
                    </>
                  )}
                  {withdrawResult.lockedRateTomanPerUsd != null && (
                    <>
                      {strings.wallet.lockedRateWord}:{" "}
                      <Num>
                        1 USD = {formatGrouped(withdrawResult.lockedRateTomanPerUsd, "en")}
                      </Num>{" "}
                      {strings.wallet.toman}
                      <br />
                    </>
                  )}
                  {(withdrawResult.usdHeld ?? withdrawResult.amountUsd) != null && (
                    <>
                      {strings.wallet.usdHeldWord}:{" "}
                      <Num>
                        ${(withdrawResult.usdHeld ?? withdrawResult.amountUsd).toFixed(2)}
                      </Num>
                    </>
                  )}
                </span>
              )}
              <button className="btn-gold" onClick={() => setSheet(null)} style={{ padding: "0 28px", marginTop: 6 }}>
                {strings.wallet.doneWord}
              </button>
            </div>
          )}
        </BottomSheet>
      )}
    </div>
  );
}

function RequestRow({
  request,
  strings,
  statusLabel,
  methodLabel,
}: {
  request: WalletRequest;
  strings: Strings;
  statusLabel: (status: string) => string;
  methodLabel: (method?: string) => string;
}) {
  const { language } = useLanguage();
  const status = request.status.trim().toLowerCase();
  const rial = isRialEntry(request);
  const pill =
    status === "rejected" || status === "cancelled"
      ? { bg: "rgba(255,107,74,0.14)", color: "var(--coral-text)" }
      : status === "paid" || status === "completed" || status === "confirmed" || status === "approved"
        ? { bg: "rgba(47,191,143,0.14)", color: "var(--teal-text)" }
        : { bg: "var(--bg-accent)", color: "var(--gold-text)" };
  const Icon = request.kind === "topup" ? IconArrowDownLeft : IconArrowUpRight;
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 12,
        background: "var(--card)",
        border: "1px solid var(--hairline)",
        borderRadius: "var(--radius-card)",
        padding: "12px 14px",
        minHeight: 56,
      }}
    >
      <span
        style={{
          width: 36,
          height: 36,
          borderRadius: "50%",
          flexShrink: 0,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "var(--surface-1)",
          border: "1px solid var(--hairline)",
          color: "var(--gold-text)",
        }}
      >
        {status === "pending" || status === "processing" ? <IconClock size={17} /> : <Icon size={17} />}
      </span>
      <span style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 2 }}>
        <span style={{ fontSize: 14, fontWeight: 600, color: "var(--text-1)" }}>
          {request.kind === "topup" ? strings.wallet.topUpRequestLabel : strings.wallet.txType.withdrawal}
          {" · "}
          {methodLabel(request.method)}
        </span>
        {rial && (request.amountToman != null || request.amountRial != null) && (
          <span style={{ fontSize: 12, color: "var(--text-2)", lineHeight: 1.5 }}>
            {formatGrouped(request.amountToman ?? (request.amountRial ?? 0) / 10, language)}{" "}
            {strings.wallet.toman}
            {request.lockedRateTomanPerUsd != null && (
              <>
                <br />
                {strings.wallet.lockedRateWord}{" "}
                <Num>1 USD = {formatGrouped(request.lockedRateTomanPerUsd, "en")}</Num>{" "}
                {strings.wallet.toman}
              </>
            )}
          </span>
        )}
        {request.createdAtMs != null && (
          <span style={{ fontSize: 12, color: "var(--text-2)" }}>
            <Num>{formatDate(request.createdAtMs)}</Num>
          </span>
        )}
      </span>
      <span style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 4 }}>
        {request.amountUsd != null && (
          <span style={{ fontSize: 14, fontWeight: 700, color: "var(--text-1)" }}>
            <Num>
              {request.kind === "topup" ? "+" : "−"}${request.amountUsd.toFixed(2)}
            </Num>
          </span>
        )}
        <span
          style={{
            fontSize: 11,
            fontWeight: 700,
            padding: "3px 9px",
            borderRadius: 100,
            background: pill.bg,
            color: pill.color,
          }}
        >
          {statusLabel(request.status)}
        </span>
      </span>
    </div>
  );
}

function MethodCard({
  icon,
  title,
  description,
  external,
  chevronStyle,
  onClick,
}: {
  icon: React.ReactNode;
  title: string;
  description: string;
  external?: boolean;
  chevronStyle?: CSSProperties;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      style={{
        width: "100%",
        minHeight: 68,
        display: "flex",
        alignItems: "center",
        gap: 12,
        background: "var(--surface-1)",
        border: "1px solid var(--hairline)",
        borderRadius: "var(--radius-card)",
        padding: "14px 16px",
        textAlign: "start",
        color: "var(--text-1)",
        cursor: "pointer",
      }}
    >
      <span
        style={{
          width: 44,
          height: 44,
          borderRadius: "50%",
          flexShrink: 0,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "var(--bg-accent)",
          color: "var(--gold-text)",
        }}
      >
        {icon}
      </span>
      <span style={{ flex: 1, display: "flex", flexDirection: "column", gap: 2 }}>
        <span style={{ fontSize: 15, fontWeight: 700 }}>{title}</span>
        <span style={{ fontSize: 12, color: "var(--text-2)", lineHeight: 1.4 }}>{description}</span>
      </span>
      {external ? (
        <IconExternalLink size={18} color="var(--text-2)" />
      ) : (
        <IconChevronRight size={18} color="var(--text-2)" style={chevronStyle} />
      )}
    </button>
  );
}

function BackButton({ label, dir, onClick }: { label: string; dir: string; onClick: () => void }) {
  return (
    <button
      onClick={() => {
        haptic("tap");
        onClick();
      }}
      style={{
        background: "none",
        border: "none",
        color: "var(--text-2)",
        fontSize: 13,
        fontWeight: 600,
        cursor: "pointer",
        padding: 0,
        textAlign: "start",
        width: "fit-content",
        minHeight: 44,
      }}
    >
      {dir === "rtl" ? "→" : "←"} {label}
    </button>
  );
}

function InlineError({ message }: { message: string }) {
  return (
    <div role="alert" style={{ display: "flex", gap: 8, alignItems: "center", color: "var(--coral-text)", fontSize: 13 }}>
      <IconAlertTriangle size={16} stroke={1.75} />
      <span>{message}</span>
    </div>
  );
}

function SummaryRow({
  label,
  children,
  last,
}: {
  label: string;
  children: React.ReactNode;
  last?: boolean;
}) {
  return (
    <div
      style={{
        display: "flex",
        justifyContent: "space-between",
        gap: 16,
        padding: "10px 0",
        borderBottom: last ? "none" : "1px solid var(--hairline)",
        fontSize: 13,
      }}
    >
      <dt style={{ color: "var(--text-2)", flexShrink: 0 }}>{label}</dt>
      <dd style={{ margin: 0, fontWeight: 600, color: "var(--text-1)", textAlign: "end" }}>{children}</dd>
    </div>
  );
}

const iconBtnStyle: CSSProperties = {
  width: 44,
  height: 44,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  background: "transparent",
  border: "none",
  borderRadius: "50%",
  color: "var(--text-2)",
  cursor: "pointer",
};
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
