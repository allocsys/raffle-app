// Screen 2 — Item detail. Real backend API integration via GET /api/items/:id.
// Reconciles backend item response (id, title, imageUrl, priceUsd, oddsDenominator, ticketsSold,
// ticketsTotal, endsAt, isPaused, status) with frontend requirements: computes priceToman and
// timeLeftLabel client-side, defaults watchlisted to false with a TODO, handles loading & error states,
// and renders a neutral surface-1 paused state per design instructions when isPaused or status is paused.
import { useState, useEffect, useRef, useCallback, type CSSProperties } from "react";
import { ItemImage, SponsorAvatar, type Item } from "@/components/ItemCard";
import { channelUrl, normalizeEscrowed, normalizeItemSponsor, type ItemSponsor } from "@/lib/sponsor";
import { IconExternalLink, IconShieldCheck } from "@tabler/icons-react";
import { useLanguage, Ltr, Num, OddsText, Countdown, type Strings } from "@/lib/i18n";
import { formatGrouped } from "@/lib/wallet";
import { apiFetch, newIdempotencyKey } from "@/lib/api";
import { normalizeReferral, parseLimitExceeded } from "@/lib/contracts";
import { limitExceededMessage } from "@/lib/limitMessage";
import { isPurchasable } from "@/screens/Feed";
import { usePlatformRate, useStarsToUsdRate } from "@/lib/platformRate";
import { ErrorState, ProgressBar, ProgressRing } from "@/components/ui";
import { formatPct, isAlmostFull, progressPct, ticketsLeft, winChancePct } from "@/lib/feed";
import { haptic } from "@/lib/telegram";
import { useNow } from "@/lib/ticker";
import { finalHourCountdown } from "@/lib/drawReveal";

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
  /** Tap on the sponsor card opens the public sponsor profile. */
  onOpenSponsor?: (username: string, summary: ItemSponsor) => void;
}

/** Server cap per purchase (tickets route). */
const MAX_TICKETS_PER_PURCHASE = 1000;

export function ItemDetail({ itemId, watchlisted = false, onToggleWatchlist, onBack, onPurchased, onViewDraw, onViewOutcome, onOpenSponsor }: ItemDetailProps) {
  const { strings, dir, language } = useLanguage();
  const usdToTomanRate = usePlatformRate();
  const starsToUsdRate = useStarsToUsdRate();
  const [freeTickets, setFreeTickets] = useState(0);
  const [qty, setQty] = useState(1);
  const [item, setItem] = useState<Item | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [buying, setBuying] = useState(false);
  const [buyError, setBuyError] = useState<string | null>(null);
  const [balanceUsd, setBalanceUsd] = useState<number | null>(null);
  const now = useNow(1000); // shared ticker (item 28)
  const msRemaining = item?.endsAt ? Math.max(0, item.endsAt - now) : 0;
  // One Idempotency-Key per purchase attempt (item + quantity). Reused when the
  // same attempt is retried after a network/ambiguous failure so the backend
  // cannot double-charge; a quantity change or a success starts a new attempt.
  const idempotencyRef = useRef<{ key: string; itemId: string; qty: number; free: boolean } | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiFetch("/api/referral")
      .then(async (res) => {
        if (res.ok && !cancelled) setFreeTickets(normalizeReferral(await res.json()).freeTickets);
      })
      .catch(() => { /* the free-ticket button just stays hidden */ });
    return () => { cancelled = true; };
  }, [itemId]);

  // Real fetch (POST /api/items/:itemId/tickets -- see tickets.ts's row-locked, wallet-checked
  // transaction). On success, optimistically reflects the purchase locally (the endpoint only
  // returns ticketNumbers, not the updated item, so ticketsSold/status are bumped client-side
  // rather than re-fetched) and calls onPurchased with this item's real data.
  async function handleBuy(free = false) {
    if (!item || buying || !isPurchasable(item)) return;
    setBuying(true);
    setBuyError(null);
    const count = free ? 1 : qty;
    const attempt = idempotencyRef.current;
    if (!attempt || attempt.itemId !== itemId || attempt.qty !== count || attempt.free !== free) {
      idempotencyRef.current = { key: newIdempotencyKey(), itemId, qty: count, free };
    }
    const key = idempotencyRef.current!.key;
    try {
      const res = await apiFetch(`/api/items/${itemId}/tickets`, {
        method: "POST",
        body: { quantity: count, idempotencyKey: key, ...(free ? { useFreeTicket: true } : {}) },
        headers: { "Idempotency-Key": key },
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        const limit = parseLimitExceeded(res.status, body);
        setBuyError(
          limit ? limitExceededMessage(limit, strings, language) : mapBuyError(body.error, strings.itemDetail.buyErrors),
        );
        setBuying(false);
        return;
      }
      idempotencyRef.current = null;
      haptic("success");
      const purchasedItem = item;
      setItem((prev) => {
        if (!prev) return prev;
        const ticketsSold = prev.ticketsSold + count;
        const status = ticketsSold >= prev.ticketsTotal ? "sold_out" : prev.status;
        return { ...prev, ticketsSold, status };
      });
      if (free) setFreeTickets((n) => Math.max(0, n - 1));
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
      const res = await apiFetch(`/api/items/${itemId}`, { cacheTtlMs: 10_000 });
      if (!res.ok) throw new Error(`Failed to load item (${res.status})`);
      const data = (await res.json()) as { item?: Record<string, unknown> };
      const raw: Record<string, unknown> = data.item ?? {};
      // Reconcile backend response shape with frontend Item type
      const priceUsd = Number(raw.priceUsd ?? 1);
      const endsAt = Number(raw.endsAt ?? Date.now() + 86400000);
      const mappedItem: Item = {
          id: String(raw.id ?? itemId),
          title: typeof raw.title === "string" ? raw.title : "",
          description: typeof raw.description === "string" ? raw.description : undefined,
          imageUrl: typeof raw.imageUrl === "string" ? raw.imageUrl : undefined,
          priceUsd,
          ticketPriceToman: raw.ticketPriceToman != null ? Number(raw.ticketPriceToman) : undefined,
          // Derived at render time below (not baked in here) so a rate arriving after this fetch
          // resolves still applies -- see the priceToman line right before the JSX return.
          priceToman: 0,
          oddsDenominator: Number(raw.oddsDenominator ?? raw.ticketsTotal ?? 100),
          // Not rendered on this screen -- ItemDetail shows the live Countdown component instead.
          // Left blank rather than a hardcoded/misleading label; composing a real one safely would
          // need a shared non-mixed-language formatter (see i18n.tsx's anti-pattern note on baking
          // translated words together with numbers in one string).
          timeLeftLabel: "",
          endsAt,
          ticketsSold: Number(raw.ticketsSold ?? 0),
          ticketsTotal: Number(raw.ticketsTotal ?? 100),
          watchlisted: false, // real value comes from App via props, not this fetch
          isPaused: typeof raw.isPaused === "boolean" ? raw.isPaused : undefined,
          status: typeof raw.status === "string" ? raw.status : undefined,
          valueUsd: raw.valueUsd != null ? Number(raw.valueUsd) : undefined,
          rerollThreshold: raw.rerollThreshold != null ? Number(raw.rerollThreshold) : undefined,
          drawSeedHash: typeof raw.drawSeedHash === "string" ? raw.drawSeedHash : undefined,
          category: typeof raw.category === "string" && raw.category ? raw.category : undefined,
          sponsor: normalizeItemSponsor(raw.sponsor),
          escrowed: normalizeEscrowed(raw),
        };

      setItem(mappedItem);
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


  if (loading) {
    return (
      <div className="screen-enter" style={{ display: "flex", flexDirection: "column", gap: 16, paddingTop: 16 }} role="status" aria-label={strings.itemDetail.loading}>
        <div className="skeleton" style={{ height: 20, width: 90 }} />
        <div className="skeleton" style={{ aspectRatio: "16 / 10", borderRadius: "var(--radius-card)" }} />
        <div className="skeleton" style={{ height: 26, width: "75%" }} />
        <div className="skeleton" style={{ height: 110, borderRadius: "var(--radius-card)" }} />
        <div className="skeleton" style={{ height: 56, borderRadius: "var(--radius-sm)" }} />
      </div>
    );
  }

  if (error || !item) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 20, paddingTop: 16 }}>
        <button
          onClick={onBack}
          style={{ background: "none", border: "none", color: "var(--text-2)", fontSize: 13, cursor: "pointer", padding: "0 8px", marginInlineStart: -8, minHeight: 44, minWidth: 44, textAlign: "start", width: "fit-content" }}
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
          <ErrorState message={error || strings.itemDetail.notFound} onRetry={() => void loadItem(true)} />
        </div>
      </div>
    );
  }

  const isPaused = item.isPaused || item.status === "paused";
  const purchasable = isPurchasable(item);
  const remaining = Math.max(0, item.ticketsTotal - item.ticketsSold);
  const affordable =
    balanceUsd != null && item.priceUsd > 0 ? Math.floor(balanceUsd / item.priceUsd) : remaining;
  const maxQty = Math.max(1, Math.min(remaining, affordable, MAX_TICKETS_PER_PURCHASE));
  const effectiveQty = Math.min(qty, maxQty);
  // Keep the stored quantity (used by handleBuy) inside the cap after refreshes.
  if (qty !== effectiveQty && purchasable) {
    // Deferred to avoid setState during render warnings in concurrent mode.
    queueMicrotask(() => setQty(effectiveQty));
  }
  const priceToman = item.ticketPriceToman ?? Math.round(item.priceUsd * usdToTomanRate);
  const priceStars = Math.ceil(item.priceUsd / starsToUsdRate);
  const total = (effectiveQty * item.priceUsd).toFixed(2);
  const pct = progressPct(item);
  const left = ticketsLeft(item);
  const chance = winChancePct(effectiveQty, item.ticketsSold, item.ticketsTotal);

  return (
    <div className="screen-enter" style={{ display: "flex", flexDirection: "column", gap: 18, paddingTop: 16, paddingBottom: 8 }}>
      <button
        onClick={onBack}
        style={{ background: "none", border: "none", color: "var(--text-2)", fontSize: 13, cursor: "pointer", padding: "0 8px", marginInlineStart: -8, minHeight: 44, minWidth: 44, textAlign: "start", width: "fit-content" }}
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
            (<Num>{formatGrouped(priceToman, language)}</Num> {strings.itemCard.toman} · ⭐<Num>{priceStars}</Num> {strings.itemCard.perTicket})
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

      {item.sponsor && <SponsorCard item={item} onOpenSponsor={onOpenSponsor} />}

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
              {finalHourCountdown(msRemaining)
                ? <>{strings.draw.endsIn} <Num>{finalHourCountdown(msRemaining)}</Num></>
                : <Countdown msRemaining={msRemaining} common={strings.common} style="words" />}
            </span>
          )}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
          <ProgressRing pct={pct} size={58} label={`${pct}%`} />
          <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 7 }}>
            <ProgressBar pct={pct} hot={isAlmostFull(item)} />
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, color: "var(--text-2)" }}>
              <span><Num>{`${item.ticketsSold}/${item.ticketsTotal}`}</Num> {strings.itemCard.sold}</span>
              <span style={{ color: isAlmostFull(item) ? "var(--coral)" : "var(--text-2)", fontWeight: isAlmostFull(item) ? 700 : 400 }}>
                <Num>{left}</Num> {strings.itemCard.ticketsLeftWord}
              </span>
            </div>
          </div>
        </div>
      </div>

      {purchasable && (
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", background: "var(--card)", border: "1px solid var(--hairline)", borderRadius: "var(--radius-card)", padding: "12px 16px" }}>
          <span style={{ fontSize: 14, fontWeight: 600, color: "var(--text-1)" }}>{strings.itemDetail.quantity}</span>
          <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
            <button
              aria-label="-"
              disabled={effectiveQty <= 1}
              onClick={() => { haptic("select"); setQty(Math.max(1, effectiveQty - 1)); }}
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
              onClick={() => { haptic("select"); setQty(Math.min(maxQty, effectiveQty + 1)); }}
              style={{ ...stepperBtn, opacity: effectiveQty >= maxQty ? 0.4 : 1 }}
            >
              +
            </button>
          </div>
        </div>
      )}
      {purchasable && (
        <div style={{ display: "flex", flexDirection: "column", gap: 10, background: "var(--gradient-hero)", border: "1px solid var(--hairline)", borderRadius: "var(--radius-card)", padding: 16 }}>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {[1, 5, 10].filter((n) => n <= maxQty).map((n) => (
              <button key={n} className="chip" data-active={effectiveQty === n} aria-pressed={effectiveQty === n}
                onClick={() => { haptic("select"); setQty(n); }}>
                <Num>{n}</Num>
              </button>
            ))}
            {maxQty > 10 && (
              <button className="chip" data-active={effectiveQty === maxQty} aria-pressed={effectiveQty === maxQty}
                onClick={() => { haptic("select"); setQty(maxQty); }}>
                {strings.itemDetail.maxWord} <Num>{maxQty}</Num>
              </button>
            )}
            {balanceUsd != null && (
              <span style={{ marginInlineStart: "auto", fontSize: 12, color: "var(--text-2)", alignSelf: "center" }}>
                {strings.itemDetail.balanceWord}: <Num>${balanceUsd.toFixed(2)}</Num>
              </span>
            )}
          </div>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 12 }}>
            <span style={{ fontSize: 13, color: "var(--text-2)" }}>{strings.itemDetail.yourChance}</span>
            <span style={{ fontFamily: "var(--font-heading)", fontSize: 22, fontWeight: 800, color: "var(--gold)" }}>
              <Num>{formatPct(chance)}</Num>
            </span>
          </div>
          <ProgressBar pct={chance} />
          <p style={{ fontSize: 11, color: "var(--text-3)", margin: 0, lineHeight: 1.5 }}>{strings.itemDetail.chanceNote}</p>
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
          <div className="sticky-buy-bar">
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 11, color: "var(--text-3)" }}>
                <Num>{effectiveQty}</Num> {effectiveQty > 1 ? strings.itemDetail.ticketsWord : strings.itemDetail.ticketWord}
              </div>
              <div style={{ fontFamily: "var(--font-heading)", fontSize: 18, fontWeight: 800, color: "var(--text-1)" }}>
                <Num>${total}</Num>
              </div>
            </div>
          <button
            className="btn-gold"
            onClick={() => void handleBuy()}
            disabled={buying}
            style={{ flex: 1, padding: "14px 10px", fontSize: 15, opacity: buying ? 0.7 : 1 }}
          >
            {buying ? (
              strings.itemDetail.buying
            ) : (
              <>
                {strings.itemDetail.buyWord} <Num>{effectiveQty}</Num> {effectiveQty > 1 ? strings.itemDetail.ticketsWord : strings.itemDetail.ticketWord} · <Num>${total}</Num>
              </>
            )}
          </button>
          </div>
          {freeTickets > 0 && (
            <button onClick={() => void handleBuy(true)} disabled={buying} style={secondaryActionBtn}>
              {strings.itemDetail.useFreeTicket} (<Num>{freeTickets}</Num>)
            </button>
          )}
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
    case "daily_ticket_spend_limit_exceeded":
      return errors.dailyLimitExceeded;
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
  width: 44,
  height: 44,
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

/** Sponsored campaign detail: channel identity (tap -> public profile),
 *  stats, escrow badge, channel link. */
function SponsorCard({
  item,
  onOpenSponsor,
}: {
  item: Item;
  onOpenSponsor?: (username: string, summary: ItemSponsor) => void;
}) {
  const { strings, dir, language } = useLanguage();
  const sponsor = item.sponsor!;
  const url = channelUrl(sponsor.username);
  const stats: Array<{ label: string; value: React.ReactNode }> = [];
  if (sponsor.subscriberCount != null) {
    stats.push({ label: strings.sponsor.detailSubscribers, value: <Num>{formatGrouped(sponsor.subscriberCount, language)}</Num> });
  }
  if (sponsor.campaignsRun != null) {
    stats.push({ label: strings.sponsor.detailCampaignsRun, value: <Num>{sponsor.campaignsRun}</Num> });
  }
  if (sponsor.prizesPaidUsd != null) {
    stats.push({ label: strings.sponsor.detailPrizesPaid, value: <Num>${sponsor.prizesPaidUsd.toFixed(2)}</Num> });
  }
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 12,
        background: "var(--gradient-hero)",
        border: "1px solid var(--hairline)",
        borderRadius: "var(--radius-card)",
        padding: 16,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        {(() => {
          const identity = (
            <>
              <SponsorAvatar sponsor={sponsor} size={44} />
              <span style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 1 }}>
                <span style={{ fontSize: 11, color: "var(--text-2)", textTransform: "uppercase", letterSpacing: "0.06em", fontWeight: 700 }}>
                  {strings.sponsor.detailSponsorTitle}
                </span>
                <span style={{ fontFamily: "var(--font-heading)", fontSize: 16, fontWeight: 700, color: "var(--text-1)" }}>
                  {sponsor.channelTitle ?? (sponsor.username ? `@${sponsor.username}` : "")}
                </span>
                {sponsor.username && sponsor.channelTitle && (
                  <span style={{ fontSize: 13, color: "var(--text-2)" }}>
                    <Ltr>@{sponsor.username}</Ltr>
                  </span>
                )}
              </span>
              {sponsor.username && onOpenSponsor && (
                <span aria-hidden="true" style={{ color: "var(--text-3)", fontSize: 18, flexShrink: 0 }}>
                  {dir === "rtl" ? "‹" : "›"}
                </span>
              )}
            </>
          );
          const identityStyle: CSSProperties = {
            display: "flex",
            alignItems: "center",
            gap: 12,
            flex: 1,
            minWidth: 0,
            minHeight: 44,
            textAlign: "start",
          };
          return sponsor.username && onOpenSponsor ? (
            <button
              type="button"
              aria-label={`${strings.sponsor.viewSponsorProfile}: ${sponsor.channelTitle ?? `@${sponsor.username}`}`}
              onClick={() => {
                haptic("tap");
                onOpenSponsor(sponsor.username!, sponsor);
              }}
              style={{ ...identityStyle, background: "none", border: "none", padding: 0, cursor: "pointer", font: "inherit" }}
            >
              {identity}
            </button>
          ) : (
            <div style={identityStyle}>{identity}</div>
          );
        })()}
        <div style={{ display: "flex", flexDirection: "column", gap: 6, alignItems: "flex-end" }}>
          <span
            style={{
              background: "rgba(124,92,255,0.16)",
              color: "var(--violet-text)",
              fontSize: 11,
              fontWeight: 700,
              padding: "3px 9px",
              borderRadius: 100,
            }}
          >
            {strings.itemCard.sponsored}
          </span>
          {item.escrowed && (
            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 3,
                background: "var(--bg-success)",
                color: "var(--teal-text)",
                fontSize: 11,
                fontWeight: 700,
                padding: "3px 9px",
                borderRadius: 100,
              }}
            >
              <IconShieldCheck size={12} stroke={2} /> {strings.itemCard.escrowed}
            </span>
          )}
        </div>
      </div>
      {stats.length > 0 && (
        <div style={{ display: "flex", gap: 12 }}>
          {stats.map((stat) => (
            <div
              key={stat.label}
              style={{
                flex: 1,
                background: "var(--card)",
                border: "1px solid var(--hairline)",
                borderRadius: "var(--radius-sm)",
                padding: "10px 12px",
                textAlign: "center",
              }}
            >
              <div style={{ fontFamily: "var(--font-heading)", fontSize: 15, fontWeight: 800, color: "var(--text-1)" }}>
                {stat.value}
              </div>
              <div style={{ fontSize: 11, color: "var(--text-2)", marginTop: 2 }}>{stat.label}</div>
            </div>
          ))}
        </div>
      )}
      {url && (
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13, fontWeight: 600, minHeight: 44 }}
        >
          {strings.sponsor.viewChannel} <IconExternalLink size={15} />
        </a>
      )}
    </div>
  );
}
