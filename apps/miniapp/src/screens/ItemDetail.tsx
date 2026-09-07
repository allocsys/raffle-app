// Screen 2 — Item detail. Real backend API integration via GET /api/items/:id.
// Reconciles backend item response (id, title, imageUrl, priceUsd, oddsDenominator, ticketsSold,
// ticketsTotal, endsAt, isPaused, status) with frontend requirements: computes priceToman and
// timeLeftLabel client-side, defaults watchlisted to false with a TODO, handles loading & error states,
// and renders a neutral surface-1 paused state per design instructions when isPaused or status is paused.
import { useState, useEffect, type CSSProperties } from "react";
import { ItemImage, type Item } from "@/components/ItemCard";
import { useLanguage, Num, OddsText, Countdown, type Strings } from "@/lib/i18n";
import { apiFetch } from "@/lib/api";
import { usePlatformRate } from "@/lib/platformRate";

interface ItemDetailProps {
  itemId: string;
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

export function ItemDetail({ itemId, onBack, onPurchased, onViewDraw, onViewOutcome }: ItemDetailProps) {
  const { strings, dir } = useLanguage();
  const usdToTomanRate = usePlatformRate();
  const [qty, setQty] = useState(1);
  const [item, setItem] = useState<Item | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [msRemaining, setMsRemaining] = useState(0);
  const [buying, setBuying] = useState(false);
  const [buyError, setBuyError] = useState<string | null>(null);

  // Real fetch (POST /api/items/:itemId/tickets -- see tickets.ts's row-locked, wallet-checked
  // transaction). On success, optimistically reflects the purchase locally (the endpoint only
  // returns ticketNumbers, not the updated item, so ticketsSold/status are bumped client-side
  // rather than re-fetched) and calls onPurchased with this item's real data.
  async function handleBuy() {
    if (!item || buying) return;
    setBuying(true);
    setBuyError(null);
    try {
      const res = await apiFetch(`/api/items/${itemId}/tickets`, { method: "POST", body: { quantity: qty } });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setBuyError(mapBuyError(body.error, strings.itemDetail.buyErrors));
        setBuying(false);
        return;
      }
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

  useEffect(() => {
    let mounted = true;
    setLoading(true);
    setError(null);

    apiFetch(`/api/items/${itemId}`)
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(`Failed to load item (${res.status})`);
        }
        const data = (await res.json()) as { item: any };
        if (!mounted) return;

        const raw = data.item;
        // Reconcile backend response shape with frontend Item type
        const priceUsd = Number(raw.priceUsd ?? 1);
        const endsAt = Number(raw.endsAt ?? Date.now() + 86400000);
        
        const mappedItem: Item = {
          id: raw.id,
          title: raw.title,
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
          watchlisted: false, // TODO: wire up watchlist API when available
          isPaused: raw.isPaused,
          status: raw.status,
        };

        setItem(mappedItem);
        setMsRemaining(Math.max(0, endsAt - Date.now()));
        setLoading(false);
      })
      .catch(() => {
        if (!mounted) return;
        setError(strings.itemDetail.loadError);
        setLoading(false);
      });

    return () => {
      mounted = false;
    };
  }, [itemId]);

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
  const priceToman = Math.round(item.priceUsd * usdToTomanRate);
  const total = (qty * item.priceUsd).toFixed(2);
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

      {!isPaused && (
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", background: "var(--card)", border: "1px solid var(--hairline)", borderRadius: "var(--radius-card)", padding: "12px 16px" }}>
          <span style={{ fontSize: 14, fontWeight: 600, color: "var(--text-1)" }}>{strings.itemDetail.quantity}</span>
          <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
            <button onClick={() => setQty((q) => Math.max(1, q - 1))} style={stepperBtn}>
              −
            </button>
            <span style={{ fontSize: 16, fontWeight: 600, color: "var(--text-1)", minWidth: 20, textAlign: "center" }}>
              <Num>{qty}</Num>
            </span>
            <button onClick={() => setQty((q) => q + 1)} style={stepperBtn}>
              +
            </button>
          </div>
        </div>
      )}

      {isPaused ? (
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
          {strings.itemDetail.temporarilyPaused}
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
                {strings.itemDetail.buyWord} <Num>{qty}</Num> {qty > 1 ? strings.itemDetail.ticketsWord : strings.itemDetail.ticketWord} · <Num>${total}</Num>
              </>
            )}
          </button>
          {buyError && (
            <span style={{ fontSize: 13, color: "var(--coral)", textAlign: "center" }}>{buyError}</span>
          )}
        </>
      )}

      <button
        onClick={() => setItem((prev) => prev ? { ...prev, watchlisted: !prev.watchlisted } : prev)}
        style={{ background: "none", border: "none", color: "var(--text-2)", fontSize: 13, cursor: "pointer", textAlign: "center" }}
      >
        {item.watchlisted ? strings.itemDetail.removeFromWatchlist : strings.itemDetail.addToWatchlist}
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
