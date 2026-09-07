import { useState, useEffect } from "react";
import { BottomTabBar, type TabKey } from "@/components/BottomTabBar";
import { Feed } from "@/screens/Feed";
import { Watchlist } from "@/screens/Watchlist";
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
  const [watchlistedIds, setWatchlistedIds] = useState<Set<string>>(new Set());
  const [itemsLoading, setItemsLoading] = useState(true);
  const [itemsError, setItemsError] = useState(false);
  const [itemsErrorDetail, setItemsErrorDetail] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;
    setItemsLoading(true);
    setItemsError(false);
    setItemsErrorDetail(null);

    apiFetch("/api/items")
      .then(async (res) => {
        if (!res.ok) {
          const bodyText = await res.text().catch(() => "");
          throw new Error(`HTTP ${res.status}${bodyText ? `: ${bodyText}` : ""}`);
        }
        const data = (await res.json()) as { items: any[] };
        if (!mounted) return;

        const mapped: FetchedItem[] = data.items.map((raw) => {
          const priceUsd = Number(raw.priceUsd ?? 1);
          return {
            id: raw.id,
            title: raw.title,
            imageUrl: raw.imageUrl,
            priceUsd,
            oddsDenominator: raw.oddsDenominator ?? raw.ticketsTotal ?? 100,
            timeLeftLabel: "",
            endsAt: Number(raw.endsAt ?? Date.now()),
            ticketsSold: raw.ticketsSold ?? 0,
            ticketsTotal: raw.ticketsTotal ?? 100,
            isPaused: raw.isPaused,
            status: raw.status,
          };
        });
        setRawItems(mapped);
        setItemsLoading(false);
      })
      .catch((err: unknown) => {
        if (!mounted) return;
        setItemsError(true);
        setItemsErrorDetail(err instanceof Error ? err.message : String(err));
        setItemsLoading(false);
      });

    return () => {
      mounted = false;
    };
  }, []);

  // Persisted watchlist (apps/backend/src/api/routes/watchlist.ts / migrations/0008_watchlist.sql)
  // -- fetched once on mount to seed watchlistedIds; toggleWatchlist below keeps it in sync from
  // there via optimistic local updates + fire-and-forget POST/DELETE calls.
  useEffect(() => {
    let mounted = true;
    apiFetch("/api/watchlist")
      .then(async (res) => {
        if (!res.ok) return;
        const data = (await res.json()) as { itemIds: string[] };
        if (mounted) setWatchlistedIds(new Set(data.itemIds));
      })
      .catch(() => {
        // Non-fatal -- watchlist just starts empty if this fails, same as before this was wired up.
      });
    return () => {
      mounted = false;
    };
  }, []);

  const items: Item[] = rawItems.map((item) => ({
    ...item,
    priceToman: Math.round(item.priceUsd * usdToTomanRate),
    watchlisted: watchlistedIds.has(item.id),
  }));

  // Shared by TopUpDetail's onComplete (usdt/bnb/irr) and Wallet's onStarsComplete (stars) --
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
    apiFetch(`/api/watchlist/${id}`, { method: isCurrentlyWatchlisted ? "DELETE" : "POST" }).catch(() => {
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
            errorDetail={itemsErrorDetail}
            onToggleWatchlist={toggleWatchlist}
            onSelectItem={(itemId) => setRoute({ screen: "itemDetail", itemId })}
          />
        );
      case "watchlist":
        return (
          <Watchlist
            items={items}
            loading={itemsLoading}
            error={itemsError}
            onToggleWatchlist={toggleWatchlist}
            onSelectItem={(itemId) => setRoute({ screen: "itemDetail", itemId })}
            onNavigateToFeed={() => setActiveTab("feed")}
          />
        );
      case "wallet":
        return (
          <Wallet
            onTopUp={() => setRoute({ screen: "topup", methodId: "usdt" })}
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
