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
import { TopUpDetail, type TopUpMethodId } from "@/screens/TopUpDetail";
import { FirstChargeBonus } from "@/screens/FirstChargeBonus";
import { Outcome } from "@/screens/Outcome";
import { ShareCard, type ShareCardVariant } from "@/screens/ShareCard";
import { type Item } from "@/components/ItemCard";
import { apiFetch } from "@/lib/api";
import { PlatformRateProvider, usePlatformRate } from "@/lib/platformRate";

// Navigation: bottom tabs (Feed/Watchlist/Wallet/Profile) plus a lightweight stack for screens
// that sit outside the tab bar. Profile renders Settings (screen 20), which links out to Referral
// (5) and KYC (10); Wallet links out to TopUpDetail (9), whose IRR flow's CTA stands in for "came
// back from the gateway having completed a first payment" and triggers the FirstChargeBonus modal
// (11) as a scaffold trigger. Draw (3) and Outcome (12) are both real, itemId-driven fetches now
// (GET /:itemId/draw and GET /:itemId/outcome respectively) -- ItemDetail's real "View result"
// button routes to one or the other based on the item's own status (see ItemDetail.tsx), and
// Draw redirects internally to Outcome for a 'rerolled' item (see Draw.tsx's onRerolled) since
// Outcome is the canonical screen for that status. ShareCard (13) still has no natural trigger
// yet (no backend purchase/win event to hang off of), so it's the only one still reachable via a
// dev-only preview button on ItemDetail.
type Route =
  | { screen: "tabs" }
  | { screen: "itemDetail"; itemId: string }
  | { screen: "draw"; itemId: string }
  | { screen: "referral" }
  | { screen: "kyc" }
  | { screen: "topup"; methodId: TopUpMethodId }
  | { screen: "outcome"; itemId: string }
  | { screen: "share"; variant: ShareCardVariant };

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
  const [showBonus, setShowBonus] = useState(false);

  // Shared items + watchlist state, lifted here so Feed and Watchlist (which mount/unmount
  // independently on tab switch) see the same data and toggling a heart in one screen shows up
  // in the other. Fetched once from the real backend on mount.
  //
  // IMPORTANT: there is no backend watchlist table/endpoint at all (confirmed by reading
  // apps/backend/src/api/routes — no such route exists), so `watchlistedIds` can only ever be
  // client-side state for now, not persisted across reloads or devices. See plan.md backlog for
  // when a real watchlist endpoint gets built.
  const [rawItems, setRawItems] = useState<FetchedItem[]>([]);
  const [watchlistedIds, setWatchlistedIds] = useState<Set<string>>(new Set());
  const [itemsLoading, setItemsLoading] = useState(true);
  const [itemsError, setItemsError] = useState(false);
  // TEMPORARY diagnostic (see PR): App.tsx used to swallow the actual fetch failure entirely --
  // itemsError was just a boolean, so a CORS rejection, a 401 from requireAuth, and a 500 from the
  // backend all rendered the same generic "couldn't load" text with zero way to tell them apart
  // from the UI. This surfaces the real reason (status code or thrown error message) so a
  // screenshot from the field is actually diagnostic. Safe to leave in permanently -- it's a plain
  // string, not a stack trace, and there's no per-user data at risk here (see plan.md/checkpoint:
  // no real users yet) -- but revisit whether it belongs behind a dev flag once there are.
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
            // Not rendered anywhere -- screens render a live Countdown from endsAt instead. Left
            // blank rather than a hardcoded/misleading label, same precedent as ItemDetail.tsx.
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

  // priceToman is derived here (not baked in at fetch time) so that if the platform rate
  // resolves asynchronously after items have already loaded, prices update to match rather than
  // staying stuck on the fallback rate PlatformRateProvider used while its own fetch was pending.
  const items: Item[] = rawItems.map((item) => ({
    ...item,
    priceToman: Math.round(item.priceUsd * usdToTomanRate),
    watchlisted: watchlistedIds.has(item.id),
  }));

  function toggleWatchlist(id: string) {
    setWatchlistedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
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
            onPreviewShare={(variant) => setRoute({ screen: "share", variant })}
            onViewDraw={(itemId) => setRoute({ screen: "draw", itemId })}
            onViewOutcome={(itemId) => setRoute({ screen: "outcome", itemId })}
          />
        )}
        {route.screen === "draw" && (
          <Draw
            itemId={route.itemId}
            onBack={() => setRoute({ screen: "tabs" })}
            onRerolled={(itemId) => setRoute({ screen: "outcome", itemId })}
          />
        )}
        {route.screen === "referral" && <Referral onBack={() => setRoute({ screen: "tabs" })} />}
        {route.screen === "kyc" && <Kyc onBack={() => setRoute({ screen: "tabs" })} />}
        {route.screen === "topup" && (
          <TopUpDetail
            methodId={route.methodId}
            onBack={() => setRoute({ screen: "tabs" })}
            onComplete={() => {
              setRoute({ screen: "tabs" });
              setActiveTab("wallet");
              setShowBonus(true);
            }}
          />
        )}
        {route.screen === "outcome" && (
          <Outcome itemId={route.itemId} onBack={() => setRoute({ screen: "tabs" })} />
        )}
        {route.screen === "share" && (
          <ShareCard
            variant={route.variant}
            itemTitle="iPhone 16 Pro"
            oddsDenominator={850}
            onBack={() => setRoute({ screen: "tabs" })}
          />
        )}
        {route.screen === "tabs" && renderTabContent()}
      </main>
      {route.screen === "tabs" && <BottomTabBar active={activeTab} onChange={setActiveTab} />}
      {showBonus && (
        <FirstChargeBonus topUpUsd={5} bonusUsd={2.5} onContinue={() => setShowBonus(false)} />
      )}
    </div>
  );
}
