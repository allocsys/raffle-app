import { useState, useEffect, useCallback, useRef } from "react";
import { BottomTabBar, type TabKey } from "@/components/BottomTabBar";
import { Feed } from "@/screens/Feed";
import { Watchlist } from "@/screens/Watchlist";
import { MyTickets } from "@/screens/MyTickets";
import { Wallet } from "@/screens/Wallet";
import { ItemDetail } from "@/screens/ItemDetail";
import { Draw } from "@/screens/Draw";
import { Settings } from "@/screens/Settings";
import { Referral } from "@/screens/Referral";
import { Kyc } from "@/screens/Kyc";
import { TopUpDetail, type TopUpCompleteResult, type TopUpMethodId } from "@/screens/TopUpDetail";
import { FirstChargeBonus } from "@/screens/FirstChargeBonus";
import { Outcome } from "@/screens/Outcome";
import { ShareCard, type ShareCardVariant } from "@/screens/ShareCard";
import { type Item } from "@/components/ItemCard";
import { apiFetch } from "@/lib/api";
import { normalizeWatchlist } from "@/lib/contracts";
import { getStartParam } from "@/lib/telegram";
import { PlatformRateProvider, usePlatformRate } from "@/lib/platformRate";

type Route =
  | { screen: "tabs" }
  | { screen: "itemDetail"; itemId: string }
  | { screen: "draw"; itemId: string }
  | { screen: "referral" }
  | { screen: "kyc" }
  | { screen: "topup"; methodId: TopUpMethodId }
  | { screen: "outcome"; itemId: string }
  | { screen: "share"; variant: ShareCardVariant; itemTitle: string; imageUrl?: string; oddsDenominator: number };

type FetchedItem = Omit<Item, "watchlisted" | "priceToman">;

export function App() {
  return (
    <PlatformRateProvider>
      <AppInner />
    </PlatformRateProvider>
  );
}

function AppInner() {
  const usdToTomanRate = usePlatformRate();
  const [activeTab, setActiveTab] = useState<TabKey>("feed");
  const [route, setRoute] = useState<Route>({ screen: "tabs" });
  const [bonusDetails, setBonusDetails] = useState<{ topUpUsd: number; bonusUsd: number } | null>(null);

  const [rawItems, setRawItems] = useState<FetchedItem[]>([]);
  // Watchlisted items that are not in the (open-only, first-page) feed -- paused,
  // ended, or older items -- fetched individually so the Watchlist tab does not
  // silently drop them (26 Dec 2026 audit).
  const [watchlistExtraItems, setWatchlistExtraItems] = useState<FetchedItem[]>([]);
  const [watchlistedIds, setWatchlistedIds] = useState<Set<string>>(new Set());
  const [itemsLoading, setItemsLoading] = useState(true);
  const [itemsError, setItemsError] = useState(false);

  const loadItems = useCallback(async (initial: boolean) => {
    if (initial) {
      setItemsLoading(true);
      setItemsError(false);
    }
    try {
      const res = await apiFetch("/api/items?limit=100");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { items: any[] };
      setRawItems(data.items.map(mapRawItem));
      setItemsError(false);
    } catch {
      // Never surface raw backend error detail to users (audit); the Feed shows
      // a generic localized message. Background refresh failures keep stale data.
      if (initial) setItemsError(true);
    } finally {
      if (initial) {
        setItemsLoading(false);
        // First load settled (success or error): dismiss the static intro
        // splash that covered backend cold-start time.
        (window as any).__raffleSplashDone?.();
      }
    }
  }, []);

  useEffect(() => {
    void loadItems(true);
    // Refresh while the Mini App stays open, and when it regains visibility.
    const interval = setInterval(() => {
      if (document.visibilityState === "visible") void loadItems(false);
    }, 60_000);
    const onVisible = () => {
      if (document.visibilityState === "visible") void loadItems(false);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [loadItems]);

  // Referral attribution from a startapp deep link (ref_<code>). Previously
  // getStartParam() was never called, so Mini App referral links attributed
  // nobody. Fire once per code; only remember success so a failed attempt is
  // retried on next launch. Backend must treat repeats as idempotent and must
  // only attribute genuinely new users.
  const referralAttemptedRef = useRef(false);
  useEffect(() => {
    if (referralAttemptedRef.current) return;
    referralAttemptedRef.current = true;
    const startParam = getStartParam();
    if (!startParam?.startsWith("ref_")) return;
    const code = startParam.slice("ref_".length).trim();
    if (!code) return;
    const storageKey = `referral-attributed:${code}`;
    try {
      if (localStorage.getItem(storageKey)) return;
    } catch {
      // Storage unavailable -- still attempt; backend idempotency covers repeats.
    }
    apiFetch("/api/referral/attribute", { method: "POST", body: { code } })
      .then((res) => {
        if (res.ok || res.status === 409) {
          try {
            localStorage.setItem(storageKey, "1");
          } catch {
            // Non-fatal.
          }
        }
      })
      .catch(() => {
        // Non-fatal -- retried next launch.
      });
  }, []);

  // Persisted watchlist (apps/backend/src/api/routes/watchlist.ts / migrations/0008_watchlist.sql)
  // -- fetched once on mount to seed watchlistedIds; toggleWatchlist below keeps it in sync from
  // there via optimistic local updates + fire-and-forget POST/DELETE calls.
  useEffect(() => {
    let mounted = true;
    apiFetch("/api/watchlist")
      .then(async (res) => {
        if (!res.ok) return;
        const data = normalizeWatchlist(await res.json().catch(() => null));
        if (!mounted) return;
        setWatchlistedIds(new Set(data.itemIds));
        // Contract returns full items[] -- seed extras directly instead of
        // refetching each watchlisted item outside the feed page.
        if (data.items.length > 0) setWatchlistExtraItems(data.items.map(mapRawItem));
      })
      .catch(() => {
        // Non-fatal -- watchlist just starts empty if this fails, same as before this was wired up.
      });
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    const feedIds = new Set(rawItems.map((i) => i.id));
    const extraIds = new Set(watchlistExtraItems.map((i) => i.id));
    const missing = [...watchlistedIds].filter((id) => !feedIds.has(id) && !extraIds.has(id));
    if (missing.length === 0) return;
    let cancelled = false;
    Promise.allSettled(
      missing.map(async (id) => {
        const res = await apiFetch(`/api/items/${id}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as { item: any };
        return mapRawItem(data.item);
      }),
    ).then((results) => {
      if (cancelled) return;
      const fetched = results
        .filter((r): r is PromiseFulfilledResult<FetchedItem> => r.status === "fulfilled")
        .map((r) => r.value);
      if (fetched.length > 0) {
        setWatchlistExtraItems((prev) => {
          const known = new Set(prev.map((i) => i.id));
          return [...prev, ...fetched.filter((i) => !known.has(i.id))];
        });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [rawItems, watchlistedIds, watchlistExtraItems]);

  const items: Item[] = rawItems.map((item) => ({
    ...item,
    priceToman: Math.round(item.priceUsd * usdToTomanRate),
    watchlisted: watchlistedIds.has(item.id),
  }));

  const watchlistItems: Item[] = [...rawItems, ...watchlistExtraItems.filter((e) => !rawItems.some((r) => r.id === e.id))].map((item) => ({
    ...item,
    priceToman: Math.round(item.priceUsd * usdToTomanRate),
    watchlisted: watchlistedIds.has(item.id),
  }));

  // Shared by Wallet's onStarsComplete (stars) --
  // all four top-up methods should trigger the same FirstChargeBonus modal the same way, whether
  // the completion arrives via TopUpDetail's own screen or straight from the Wallet screen (Stars
  // has no screen of its own, see Wallet.tsx / TopUpDetail.tsx header comments).
  function handleTopUpComplete(res: TopUpCompleteResult) {
    setRoute({ screen: "tabs" });
    setActiveTab("wallet");
    if (res.isFirstChargeBonus && res.amountUsd != null && res.bonusAmountUsd != null) {
      setBonusDetails({
        topUpUsd: res.amountUsd,
        bonusUsd: res.bonusAmountUsd,
      });
    }
  }

  function toggleWatchlist(id: string) {
    const isCurrentlyWatchlisted = watchlistedIds.has(id);
    setWatchlistedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    // Optimistic -- UI already updated above; this just persists it. On failure, rolled back below
    // so local state doesn't silently drift from the backend (previously just swallowed the error
    // and left the optimistic update in place -- see plan.md). Rollback re-applies the ORIGINAL
    // toggle direction (isCurrentlyWatchlisted, captured before the optimistic update above) rather
    // than re-reading current state at catch time, so it's correct even if the same id was toggled
    // again in between (unlikely given the request is typically fast, but not reading stale closure
    // state here would otherwise silently undo a later, unrelated toggle).
    apiFetch(`/api/watchlist/${id}`, { method: isCurrentlyWatchlisted ? "DELETE" : "POST" })
      .then((res) => {
        // HTTP errors (e.g. CORS-blocked DELETE preflight surfacing as a failed
        // response, 401, 500) must roll back too, not only rejected fetches.
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
      })
      .catch(() => {
        setWatchlistedIds((prev) => {
          const reverted = new Set(prev);
          if (isCurrentlyWatchlisted) reverted.add(id);
          else reverted.delete(id);
          return reverted;
        });
      });
  }

  function renderTabContent() {
    switch (activeTab) {
      case "feed":
        return (
          <Feed
            items={items}
            loading={itemsLoading}
            error={itemsError}
            onToggleWatchlist={toggleWatchlist}
            onSelectItem={(itemId) => setRoute({ screen: "itemDetail", itemId })}
            onRefresh={() => void loadItems(true)}
          />
        );
      case "tickets":
        return (
          <MyTickets
            onSelectItem={(itemId) => setRoute({ screen: "itemDetail", itemId })}
            onNavigateToFeed={() => setActiveTab("feed")}
          />
        );
      case "watchlist":
        return (
          <Watchlist
            items={watchlistItems}
            loading={itemsLoading}
            error={itemsError}
            onToggleWatchlist={toggleWatchlist}
            onSelectItem={(itemId) => setRoute({ screen: "itemDetail", itemId })}
            onNavigateToFeed={() => setActiveTab("feed")}
            onRefresh={() => void loadItems(true)}
          />
        );
      case "wallet":
        return (
          <Wallet
            onTopUp={() => setRoute({ screen: "topup", methodId: "manual" })}
            onSelectMethod={(methodId) => setRoute({ screen: "topup", methodId })}
            onStarsComplete={handleTopUpComplete}
          />
        );
      case "profile":
        return (
          <Settings
            onOpenReferral={() => setRoute({ screen: "referral" })}
            onOpenKyc={() => setRoute({ screen: "kyc" })}
          />
        );
    }
  }

  return (
    <div className="app-shell">
      <main className="app-content">
        {route.screen === "itemDetail" && (
          <ItemDetail
            itemId={route.itemId}
            watchlisted={watchlistedIds.has(route.itemId)}
            onToggleWatchlist={toggleWatchlist}
            onBack={() => setRoute({ screen: "tabs" })}
            onPurchased={(data) =>
              setRoute({ screen: "share", variant: "purchase", itemTitle: data.itemTitle, imageUrl: data.imageUrl, oddsDenominator: data.oddsDenominator })
            }
            onViewDraw={(itemId) => setRoute({ screen: "draw", itemId })}
            onViewOutcome={(itemId) => setRoute({ screen: "outcome", itemId })}
          />
        )}
        {route.screen === "draw" && (
          <Draw
            itemId={route.itemId}
            onBack={() => setRoute({ screen: "tabs" })}
            onRerolled={(itemId) => setRoute({ screen: "outcome", itemId })}
            onShareWin={(data) =>
              setRoute({ screen: "share", variant: "win", itemTitle: data.itemTitle, oddsDenominator: data.totalTickets })
            }
          />
        )}
        {route.screen === "referral" && <Referral onBack={() => setRoute({ screen: "tabs" })} />}
        {route.screen === "kyc" && <Kyc onBack={() => setRoute({ screen: "tabs" })} />}
        {route.screen === "topup" && (
          <TopUpDetail
            methodId={route.methodId}
            onBack={() => setRoute({ screen: "tabs" })}
            onComplete={handleTopUpComplete}
          />
        )}
        {route.screen === "outcome" && (
          <Outcome itemId={route.itemId} onBack={() => setRoute({ screen: "tabs" })} />
        )}
        {route.screen === "share" && (
          <ShareCard
            variant={route.variant}
            itemTitle={route.itemTitle}
            imageUrl={route.imageUrl}
            oddsDenominator={route.oddsDenominator}
            onBack={() => setRoute({ screen: "tabs" })}
          />
        )}
        {route.screen === "tabs" && renderTabContent()}
      </main>
      {route.screen === "tabs" && <BottomTabBar active={activeTab} onChange={setActiveTab} />}
      {bonusDetails && (
        <FirstChargeBonus
          topUpUsd={bonusDetails.topUpUsd}
          bonusUsd={bonusDetails.bonusUsd}
          onContinue={() => setBonusDetails(null)}
        />
      )}
    </div>
  );
}


function mapRawItem(raw: any): FetchedItem {
  const priceUsd = Number(raw.priceUsd ?? 1);
  return {
    id: raw.id,
    title: raw.title,
    description: typeof raw.description === "string" ? raw.description : undefined,
    imageUrl: raw.imageUrl,
    priceUsd,
    oddsDenominator: raw.oddsDenominator ?? raw.ticketsTotal ?? 100,
    timeLeftLabel: "",
    endsAt: Number(raw.endsAt ?? Date.now()),
    ticketsSold: raw.ticketsSold ?? 0,
    ticketsTotal: raw.ticketsTotal ?? 100,
    isPaused: raw.isPaused,
    status: raw.status,
    valueUsd: raw.valueUsd != null ? Number(raw.valueUsd) : undefined,
    rerollThreshold: raw.rerollThreshold != null ? Number(raw.rerollThreshold) : undefined,
    drawSeedHash: typeof raw.drawSeedHash === "string" ? raw.drawSeedHash : undefined,
    category: typeof raw.category === "string" && raw.category ? raw.category : undefined,
  };
}
