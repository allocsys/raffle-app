// Screen 2 — Item detail. Real backend API integration via GET /api/items/:id.
// Reconciles backend item response (id, title, imageUrl, priceUsd, oddsDenominator, ticketsSold,
// ticketsTotal, endsAt, isPaused, status) with frontend requirements: computes priceToman and
// timeLeftLabel client-side, defaults watchlisted to false with a TODO, handles loading & error states,
// and renders a neutral surface-1 paused state per design instructions when isPaused or status is paused.
import { useState, useEffect, useRef, useCallback, type CSSProperties } from "react";
import { ItemImage, type Item } from "@/components/ItemCard";
import { useLanguage, Num, OddsText, Countdown, type Strings } from "@/lib/i18n";
import { apiFetch, newIdempotencyKey } from "@/lib/api";
import { isPurchasable } from "@/screens/Feed";
import { usePlatformRate } from "@/lib/platformRate";

interface ItemDetailProps {
  itemId: string;
  /** Shared watchlist state owned by App.tsx (persisted via /api/watchlist). */
  watchlisted?: boolean;
  onToggleWatchlist?: (id: string) => void;
  onBack?: () => void;
  // Real trigger (POST /api/items/:itemId/tickets succeeded) -- called with the item's own data
  // so the caller (see App.tsx) can route to ShareCard's purchase variant with real title/image/
  // odds instead of a hardcoded preview.
  onPurchased?: (data: { itemTitle: string; imageUrl?: string; oddsDenominator: number }) => void;
  // Real fetch, not a hardcoded-prop preview (see Draw.tsx's own "real fetch" precedent). Used
  // for item.status === 'completed' | 'rerolled' -- Draw.tsx itself handles the internal redirect
  // to Outcome for 'rerolled' (see Draw.tsx's onRerolled), so this callback doesn't need to know
  // which of the two it'll end up showing.
  onViewDraw?: (itemId: string) => void;
  // Real fetch. Used only for item.status === 'refunded' -- a refunded item never gets a `draws`
  // row (see outcome.ts's route comment), so it can't go through onViewDraw at all; it has to
  // land on Outcome directly.
  onViewOutcome?: (itemId: string) => void;
}

export function ItemDetail({ itemId, watchlisted = false, onToggleWatchlist, onBack, onPurchased, onViewDraw, onViewOutcome }: ItemDetailProps) {
  const { strings, dir } = useLanguage();
  const usdToTomanRate = usePlatformRate();
  const [qty, setQty] = useState(1);
  const [item, setItem] = useState<Item | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [msRemaining, setMsRemaining] = useState(0);
  const [buying, setBuying] = useState(false);
  const [buyError, setBuyError] = useState<string | null>(null);
  const [balanceUsd, setBalanceUsd] = useState<number | null>(null);
  // One Idempotency-Key per purchase attempt (item + quantity). Reused when the
  // same attempt is retried after a network/ambiguous failure so the backend
  // cannot double-charge; a quantity change or a success starts a new attempt.
  const idempotencyRef = useRef<{ key: string; itemId: string; qty: number } | null>(null);

  // Real fetch (POST /api/items/:itemId/tickets -- see tickets.ts's row-locked, wallet-checked
  // transaction). On success, optimistically reflects the purchase locally (the endpoint only
  // returns ticketNumbers, not the updated item, so ticketsSold/status are bumped client-side
  // rather than re-fetched) and calls onPurchased with this item's real data.
  async function handleBuy() {
    if (!item || buying || !isPurchasable(item)) return;
    setBuying(true);
    setBuyError(null);
    if (!idempotencyRef.current || idempotencyRef.current.itemId !== itemId || idempotencyRef.current.qty !== qty) {
      idempotencyRef.current = { key: newIdempotencyKey(), itemId, qty };
    }
    try {
      const res = await apiFetch(`/api/items/${itemId}/tickets`, {
        method: "POST",
        body: { quantity: qty, idempotencyKey: idempotencyRef.current.key },
        headers: { "Idempotency-Key": idempotencyRef.current.key },
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setBuyError(mapBuyError(body.error, strings.itemDetail.buyErrors));
        setBuying(false);
        return;
      }
      idempotencyRef.current = null;
      const purchasedItem = item;
      setItem((prev) => {
        if (!prev) return prev;
        const ticketsSold = prev.ticketsSold + qty;
        const status = ticketsSold >= prev.ticketsTotal ? "sold_out" : prev.status;
        return { ...prev, ticketsSold, status };
      });
      setBuying(false);
      onPurchased?.({
        itemTitle: purchasedItem.title,
        imageUrl: purchasedItem.imageUrl,
        oddsDenominator: purchasedItem.oddsDenominator,
      });
    } catch {
      setBuyError(strings.itemDetail.buyErrors.generic);
      setBuying(false);
    }
  }

  const loadItem = useCallback(async (initial: boolean) => {
    if (initial) {
      setLoading(true);
      setError(null);
    }
    try {
      const res = await apiFetch(`/api/items/${itemId}`);
      if (!res.ok) throw new Error(`Failed to load item (${res.status})`);
      const data = (await res.json()) as { item: any };
      const raw = data.item;
      // Reconcile backend response shape with frontend Item type
      const priceUsd = Number(raw.priceUsd ?? 1);
      const endsAt = Number(raw.endsAt ?? Date.now() + 86400000);
      const mappedItem: Item = {
          id: raw.id,
          title: raw.title,
          description: typeof raw.description === "string" ? raw.description : undefined,
          imageUrl: raw.imageUrl,
          priceUsd,
          // Derived at render time below (not baked in here) so a rate arriving after this fetch
          // resolves still applies -- see the priceToman line right before the JSX return.
          priceToman: 0,
          oddsDenominator: raw.oddsDenominator ?? raw.ticketsTotal ?? 100,
          // Not rendered on this screen -- ItemDetail shows the live Countdown component instead.
          // Left blank rather than a hardcoded/misleading label; composing a real one safely would
          // need a shared non-mixed-language formatter (see i18n.tsx's anti-pattern note on baking
          // translated words together with numbers in one string).
          timeLeftLabel: "",
          endsAt,
          ticketsSold: raw.ticketsSold ?? 0,
          ticketsTotal: raw.ticketsTotal ?? 100,
          watchlisted: false, // real value comes from App via props, not this fetch
          isPaused: raw.isPaused,
          status: raw.status,
          valueUsd: raw.valueUsd != null ? Number(raw.valueUsd) : undefined,
          rerollThreshold: raw.rerollThreshold != null ? Number(raw.rerollThreshold) : undefined,
          drawSeedHash: typeof raw.drawSeedHash === "string" ? raw.drawSeedHash : undefined,
        };

      setItem(mappedItem);
      setMsRemaining(Math.max(0, endsAt - Date.now()));
    } catch {
      if (initial) setError(strings.itemDetail.loadError);
    } finally {
      if (initial) setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemId]);

  useEffect(() => {
    void loadItem(true);
    const interval = setInterval(() => {
      if (document.visibilityState === "visible") void loadItem(false);
    }, 30_000);
    // Balance caps the quantity stepper at what the user can afford; failure
    // just leaves the remaining-tickets cap in place.
    apiFetch("/api/wallet")
      .then(async (res) => {
        if (!res.ok) return;
        const data = (await res.json()) as { balanceUsd?: number };
        if (typeof data.balanceUsd === "number") setBalanceUsd(data.balanceUsd);
      })
      .catch(() => {});
    return () => clearInterval(interval);
  }, [loadItem]);

  useEffect(() => {
    if (!item?.endsAt) return;
    const interval = setInterval(() => {
      setMsRemaining(Math.max(0, item.endsAt! - Date.now()));
    }, 1000);
    return () => clearInterval(interval);
  }, [item?.endsAt]);

  if (loading) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 20, paddingTop: 16 }}>
        <button
          onClick={onBack}
          style={{ background: "none", border: "none", color: "var(--text-2)", fontSize: 13, cursor: "pointer", padding: 0, textAlign: "start", width: "fit-content" }}
        >
          {dir === "rtl" ? "→" : "←"} {strings.itemDetail.back}
        </button>
        <div style={{ display: "flex", justifyContent: "center", alignItems: "center", minHeight: 200, color: "var(--text-2)" }}>
          {strings.itemDetail.loading}
        </div>
      </div>
    );
  }

  if (error || !item) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 20, paddingTop: 16 }}>
        <button
          onClick={onBack}
          style={{ background: "none", border: "none", color: "var(--text-2)", fontSize: 13, cursor: "pointer", padding: 0, textAlign: "start", width: "fit-content" }}
        >
          {dir === "rtl" ? "→" : "←"} {strings.itemDetail.back}
        </button>
        <div style={{ display: "flex", flexDirection: "column", gap: 12, background: "var(--card)", border: "1px solid var(--hairline)", borderRadius: "var(--radius-card)", padding: 24, textAlign: "center" }}>
          <span style={{ fontSize: 15, fontWeight: 600, color: "var(--text-1)" }}>{error || strings.itemDetail.notFound}</span>
          <button
            onClick={onBack}
            style={{
              background: "var(--surface-1)",
              color: "var(--text-1)",
              border: "1px solid var(--hairline)",
              borderRadius: "var(--radius-sm)",
              padding: "10px 16px",
              fontSize: 14,
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            {strings.itemDetail.back}
          </button>
        </div>
      </div>
    );
  }

  const isPaused = item.isPaused || item.status === "paused";
  const purchasable = isPurchasable(item);
  const remaining = Math.max(0, item.ticketsTotal - item.ticketsSold);
  const affordable =
    balanceUsd != null && item.priceUsd > 0 ? Math.floor(balanceUsd / item.priceUsd) : remaining;
  const maxQty = Math.max(1, Math.min(remaining, affordable));
  const effectiveQty = Math.min(qty, maxQty);
  // Keep the stored quantity (used by handleBuy) inside the cap after refreshes.
  if (qty !== effectiveQty && purchasable) {
    // Deferred to avoid setState during render warnings in concurrent mode.
    queueMicrotask(() => setQty(effectiveQty));
  }
  const priceToman = Math.round(item.priceUsd * usdToTomanRate);
  const total = (effectiveQty * item.priceUsd).toFixed(2);
  const progressPct = Math.min(100, Math.round((item.ticketsSold / item.ticketsTotal) * 100));

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20, paddingTop: 16 }}>
      <button
        onClick={onBack}
        style={{ background: "none", border: "none", color: "var(--text-2)", fontSize: 13, cursor: "pointer", padding: 0, textAlign: "start", width: "fit-content" }}
      >
        {dir === "rtl" ? "→" : "←"} {strings.itemDetail.back}
      </button>

      <div style={{ position: "relative", aspectRatio: "16 / 10", borderRadius: "var(--radius-card)", overflow: "hidden", border: "1px solid var(--hairline)" }}>
        <ItemImage imageUrl={item.imageUrl} title={item.title} iconSize={40} />
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <h2 style={{ fontFamily: "var(--font-heading)", fontSize: 20, fontWeight: 700, color: "var(--text-1)", margin: 0, lineHeight: 1.25 }}>
          {item.title}
        </h2>
        <div style={{ display: "flex", alignItems: "baseline", gap: 6 }}>
          <span style={{ fontSize: 18, fontWeight: 700, color: "var(--gold)" }}>
            <Num>${item.priceUsd.toFixed(2)}</Num>
          </span>
          <span style={{ fontSize: 13, color: "var(--text-2)" }}>
            (<Num>{priceToman.toLocaleString()}</Num> {strings.itemCard.toman} {strings.itemCard.perTicket})
          </span>
        </div>
      </div>

      {(item.valueUsd != null || item.rerollThreshold != null || item.drawSeedHash) && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6, background: "var(--card)", border: "1px solid var(--hairline)", borderRadius: "var(--radius-card)", padding: 16, fontSize: 13, color: "var(--text-2)" }}>
          {item.valueUsd != null && (
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span>{strings.itemDetail.itemValue}</span>
              <Num>${item.valueUsd.toFixed(2)}</Num>
            </div>
          )}
          {item.rerollThreshold != null && (
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span>{strings.itemDetail.rerollThreshold}</span>
              <span><Num>{item.rerollThreshold}</Num> {strings.itemDetail.ticketsWord}</span>
            </div>
          )}
          {item.drawSeedHash && (
            <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
              <span>{strings.draw.seedHash}</span>
              <span style={{ fontFamily: "var(--font-mono, monospace)", fontSize: 11, wordBreak: "break-all" }}>{item.drawSeedHash}</span>
            </div>
          )}
        </div>
      )}

      {item.description && (
        <p style={{ fontSize: 14, color: "var(--text-2)", margin: 0, lineHeight: 1.5, whiteSpace: "pre-wrap" }}>
          {item.description}
        </p>
      )}

      <div style={{ display: "flex", flexDirection: "column", gap: 8, background: "var(--card)", border: "1px solid var(--hairline)", borderRadius: "var(--radius-card)", padding: 16 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 13, color: "var(--text-2)" }}>
          <span><OddsText n={item.oddsDenominator} /></span>
          {isPaused ? (
            <span style={{ color: "var(--text-2)", fontWeight: 600 }}>{strings.itemDetail.paused}</span>
          ) : (
            <span style={{ color: "var(--coral)", fontWeight: 600, fontVariantNumeric: "tabular-nums" }}>
              <Countdown msRemaining={msRemaining} common={strings.common} style="words" />
            </span>
          )}
        </div>

        <div
          style={{
            height: 8,
            borderRadius: 4,
            background: "var(--surface-1)",
            overflow: "hidden",
          }}
        >
          <div
            style={{
              width: `${progressPct}%`,
              height: "100%",
              background: isPaused ? "var(--text-3)" : "var(--gold)",
            }}
          />
        </div>

        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 12, color: "var(--text-2)" }}>
          <span><Num>{`${item.ticketsSold}/${item.ticketsTotal}`}</Num> {strings.itemCard.sold}</span>
          <span><Num>{progressPct}%</Num></span>
        </div>
      </div>

      {purchasable && (
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", background: "var(--card)", border: "1px solid var(--hairline)", borderRadius: "var(--radius-card)", padding: "12px 16px" }}>
          <span style={{ fontSize: 14, fontWeight: 600, color: "var(--text-1)" }}>{strings.itemDetail.quantity}</span>
          <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
            <button
              aria-label="-"
              disabled={effectiveQty <= 1}
              onClick={() => setQty(Math.max(1, effectiveQty - 1))}
              style={{ ...stepperBtn, opacity: effectiveQty <= 1 ? 0.4 : 1 }}
            >
              −
            </button>
            <span style={{ fontSize: 16, fontWeight: 600, color: "var(--text-1)", minWidth: 20, textAlign: "center" }}>
              <Num>{effectiveQty}</Num>
            </span>
            <button
              aria-label="+"
              disabled={effectiveQty >= maxQty}
              onClick={() => setQty(Math.min(maxQty, effectiveQty + 1))}
              style={{ ...stepperBtn, opacity: effectiveQty >= maxQty ? 0.4 : 1 }}
            >
              +
            </button>
          </div>
        </div>
      )}

      {!purchasable ? (
        <div
          style={{
            background: "var(--surface-1)",
            color: "var(--text-2)",
            border: "1px solid var(--hairline)",
            borderRadius: "var(--radius-sm)",
            padding: "16px 0",
            fontSize: 15,
            fontWeight: 600,
            textAlign: "center",
          }}
        >
          {isPaused
            ? strings.itemDetail.temporarilyPaused
            : remaining === 0 || item.status === "sold_out"
              ? strings.itemDetail.soldOut
              : strings.itemDetail.closed}
        </div>
      ) : (
        <>
          <button
            onClick={handleBuy}
            disabled={buying}
            style={{
              background: "var(--gold)",
              color: "var(--void)",
              border: "none",
              borderRadius: "var(--radius-sm)",
              padding: "16px 0",
              fontSize: 16,
              fontWeight: 700,
              cursor: buying ? "default" : "pointer",
              opacity: buying ? 0.7 : 1,
              boxShadow: "0 4px 12px rgba(245, 185, 53, 0.2)",
            }}
          >
            {buying ? (
              strings.itemDetail.buying
            ) : (
              <>
                {strings.itemDetail.buyWord} <Num>{effectiveQty}</Num> {effectiveQty > 1 ? strings.itemDetail.ticketsWord : strings.itemDetail.ticketWord} · <Num>${total}</Num>
              </>
            )}
          </button>
          {buyError && (
            <span style={{ fontSize: 13, color: "var(--coral)", textAlign: "center" }}>{buyError}</span>
          )}
        </>
      )}

      <button
        onClick={() => onToggleWatchlist?.(itemId)}
        style={{ background: "none", border: "none", color: "var(--text-2)", fontSize: 13, cursor: "pointer", textAlign: "center" }}
      >
        {watchlisted ? strings.itemDetail.removeFromWatchlist : strings.itemDetail.addToWatchlist}
      </button>

      {(item.status === "completed" || item.status === "rerolled" || item.status === "sold_out" || item.status === "drawing") && onViewDraw && (
        // Real fetch (GET /api/items/:itemId/draw). Covers completed (reveal), and sold_out/drawing
        // (draw claimed but not yet executed by the queue consumer -- shows the honest "pending"
        // state rather than nothing). 'rerolled' also goes through here: Draw.tsx redirects
        // internally to Outcome for that status (see Draw.tsx's onRerolled), so this button doesn't
        // need to pick between the two screens itself.
        <button onClick={() => onViewDraw(itemId)} style={secondaryActionBtn}>
          {strings.itemDetail.viewResult}
        </button>
      )}
      {item.status === "refunded" && onViewOutcome && (
        // Real fetch (GET /api/items/:itemId/outcome). A refunded item never gets a `draws` row
        // (see outcome.ts's route comment), so it can't go through onViewDraw/Draw.tsx at all --
        // Outcome is the only screen that can render this outcome.
        <button onClick={() => onViewOutcome(itemId)} style={secondaryActionBtn}>
          {strings.itemDetail.viewResult}
        </button>
      )}
    </div>
  );
}

// Maps tickets.ts's RouteError codes to a user-facing message. Falls back to the generic message
// for item_not_found/invalid_quantity (neither should be user-reachable in normal flow -- the
// former means the item vanished mid-purchase, the latter can't happen since qty only moves via
// the +/- stepper) and for any unrecognized/future code, rather than showing nothing or throwing.
function mapBuyError(code: string | undefined, errors: Strings["itemDetail"]["buyErrors"]): string {
  switch (code) {
    case "insufficient_balance":
      return errors.insufficientBalance;
    case "item_not_open":
      return errors.itemNotOpen;
    case "item_paused":
      return errors.itemPaused;
    case "not_enough_tickets_remaining":
      return errors.notEnoughTicketsRemaining;
    default:
      return errors.generic;
  }
}

const secondaryActionBtn: CSSProperties = {
  width: "100%",
  background: "var(--surface-1)",
  color: "var(--text-1)",
  border: "1px solid var(--hairline)",
  borderRadius: "var(--radius-sm)",
  padding: "14px 0",
  fontSize: 15,
  fontWeight: 600,
  cursor: "pointer",
};

const stepperBtn: CSSProperties = {
  width: 36,
  height: 36,
  borderRadius: "50%",
  border: "1px solid var(--hairline)",
  background: "var(--surface-1)",
  color: "var(--text-1)",
  fontSize: 18,
  cursor: "pointer",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
};
