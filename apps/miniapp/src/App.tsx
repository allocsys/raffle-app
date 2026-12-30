import { useState, useEffect, useCallback, useMemo, useRef, lazy, Suspense } from "react";
import { BottomTabBar, type TabKey } from "@/components/BottomTabBar";
import { useLanguage } from "@/lib/i18n";
import { Feed } from "@/screens/Feed";
import type { TopUpCompleteResult, TopUpMethodId } from "@/screens/TopUpDetail";
import type { ShareCardVariant } from "@/screens/ShareCard";

// Code-splitting (item 19): Feed is first paint and stays eager; every other
// screen loads on first navigation.
const Watchlist = lazy(() => import("@/screens/Watchlist").then((m) => ({ default: m.Watchlist })));
const MyTickets = lazy(() => import("@/screens/MyTickets").then((m) => ({ default: m.MyTickets })));
const Wallet = lazy(() => import("@/screens/Wallet").then((m) => ({ default: m.Wallet })));
const ItemDetail = lazy(() => import("@/screens/ItemDetail").then((m) => ({ default: m.ItemDetail })));
const Draw = lazy(() => import("@/screens/Draw").then((m) => ({ default: m.Draw })));
const Settings = lazy(() => import("@/screens/Settings").then((m) => ({ default: m.Settings })));
const Referral = lazy(() => import("@/screens/Referral").then((m) => ({ default: m.Referral })));
const Kyc = lazy(() => import("@/screens/Kyc").then((m) => ({ default: m.Kyc })));
const TopUpDetail = lazy(() => import("@/screens/TopUpDetail").then((m) => ({ default: m.TopUpDetail })));
const FirstChargeBonus = lazy(() => import("@/screens/FirstChargeBonus").then((m) => ({ default: m.FirstChargeBonus })));
const Outcome = lazy(() => import("@/screens/Outcome").then((m) => ({ default: m.Outcome })));
const ShareCard = lazy(() => import("@/screens/ShareCard").then((m) => ({ default: m.ShareCard })));
const SponsorHub = lazy(() => import("@/screens/SponsorHub").then((m) => ({ default: m.SponsorHub })));
const SponsorProfile = lazy(() => import("@/screens/SponsorProfile").then((m) => ({ default: m.SponsorProfile })));
const Onboarding = lazy(() => import("@/components/Onboarding").then((m) => ({ default: m.Onboarding })));

function ScreenFallback() {
  const { strings } = useLanguage();
  return (
    <div role="status" aria-label={strings.common.loading} style={{ display: "flex", flexDirection: "column", gap: 12, paddingTop: 16 }}>
      <div className="skeleton" style={{ height: 180, borderRadius: "var(--radius-card)" }} />
      <div className="skeleton" style={{ height: 56, borderRadius: "var(--radius-sm)" }} />
      <div className="skeleton" style={{ height: 56, borderRadius: "var(--radius-sm)" }} />
    </div>
  );
}
import { type Item } from "@/components/ItemCard";
import { apiFetch } from "@/lib/api";
import { normalizeWatchlist } from "@/lib/contracts";
import { normalizeEscrowed, normalizeItemSponsor, type ItemSponsor } from "@/lib/sponsor";
import { getStartParam } from "@/lib/telegram";
import { hasSeenOnboarding, markOnboardingSeen, shouldShowOnboarding } from "@/lib/onboarding";
import { AgeGate } from "@/components/AgeGate";
import { ScreenErrorBoundary } from "@/components/ScreenErrorBoundary";
import { PlatformRateProvider, usePlatformRate } from "@/lib/platformRate";

type Route =
  | { screen: "tabs" }
  | { screen: "itemDetail"; itemId: string }
  | { screen: "draw"; itemId: string }
  | { screen: "referral" }
  | { screen: "sponsor" }
  | { screen: "sponsorProfile"; username: string; summary?: ItemSponsor | null; returnItemId?: string }
  | { screen: "kyc" }
  | { screen: "topup"; methodId: TopUpMethodId }
  | { screen: "outcome"; itemId: string }
  | { screen: "share"; variant: ShareCardVariant; itemTitle: string; imageUrl?: string; oddsDenominator: number };

type FetchedItem = Omit<Item, "watchlisted" | "priceToman">;

export function App() {
  return (
    <PlatformRateProvider>
      <AppInner />
      <AgeGate />
    </PlatformRateProvider>
  );
}

function AppInner() {
  const usdToTomanRate = usePlatformRate();
  const [activeTab, setActiveTab] = useState<TabKey>("feed");
  const [walletSheet, setWalletSheet] = useState<"topup" | "withdraw">();
  const [route, setRoute] = useState<Route>({ screen: "tabs" });
  const [bonusDetails, setBonusDetails] = useState<{ topUpUsd: number; bonusUsd: number } | null>(null);
  // Onboarding tutorial: "first" = first-open run, "replay" = from Profile.
  const [onboardingMode, setOnboardingMode] = useState<"first" | "replay" | null>(null);
  const onboardingCheckedRef = useRef(false);

  const [rawItems, setRawItems] = useState<FetchedItem[]>([]);
  // Watchlisted items that are not in the (open-only, first-page) feed -- paused,
  // ended, or older items -- fetched individually so the Watchlist tab does not
  // silently drop them (26 Dec 2026 audit).
  const [watchlistExtraItems, setWatchlistExtraItems] = useState<FetchedItem[]>([]);
  const [watchlistedIds, setWatchlistedIds] = useState<Set<string>>(new Set());
  const [itemsLoading, setItemsLoading] = useState(true);
  const [itemsError, setItemsError] = useState(false);

  const loadSeq = useRef(0);
  const loadItems = useCallback(async (initial: boolean, force = false) => {
    const seq = ++loadSeq.current;
    if (initial) {
      setItemsLoading(true);
      setItemsError(false);
    }
    try {
      // Follow nextCursor so items past the first 100 are not dropped. The
      // page cap bounds a runaway cursor.
      const all: unknown[] = [];
      let cursor: string | null = null;
      for (let page = 0; page < 10; page++) {
        const url: string = `/api/items?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
        const res: Response = await apiFetch(url, { cacheTtlMs: 15_000, forceRefresh: force });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as { items?: unknown[]; nextCursor?: string | null };
        all.push(...(data.items ?? []));
        cursor = data.nextCursor ?? null;
        if (!cursor) break;
      }
      if (seq !== loadSeq.current) return; // newer load superseded this one
      setRawItems((all as Parameters<typeof mapRawItem>[0][]).map(mapRawItem));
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
        window.__raffleSplashDone?.();
      }
    }
  }, []);

  useEffect(() => {
    void loadItems(true);
    // Refresh while the Mini App stays open, and when it regains visibility.
    const interval = setInterval(() => {
      if (document.visibilityState === "visible") void loadItems(false);
    }, 120_000);
    const onVisible = () => {
      if (document.visibilityState === "visible") void loadItems(false);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [loadItems]);

  // Onboarding: show once on first open, only after the first load settled
  // (intro splash dismissed) and on the tabs screen -- never over a deep-linked
  // item. Checked once per launch; replay from Profile bypasses the flag.
  useEffect(() => {
    if (onboardingCheckedRef.current || itemsLoading || route.screen !== "tabs") return;
    onboardingCheckedRef.current = true;
    if (shouldShowOnboarding({ seen: hasSeenOnboarding(), appReady: !itemsLoading })) {
      setOnboardingMode("first");
    }
  }, [itemsLoading, route.screen]);

  function handleOnboardingClose(finished: boolean, goSponsor?: boolean) {
    markOnboardingSeen();
    setOnboardingMode(null);
    if (goSponsor) {
      setRoute({ screen: "sponsor" });
    } else if (finished) {
      // "Get started" drops into the feed (also from a Profile replay).
      setRoute({ screen: "tabs" });
      setActiveTab("feed");
    }
  }

  // Referral attribution from a startapp deep link (ref_<code>). Previously
  // getStartParam() was never called, so Mini App referral links attributed
  // nobody. Fire once per code; only remember success so a failed attempt is
  // retried on next launch. Backend must treat repeats as idempotent and must
  // only attribute genuinely new users.
  const referralAttemptedRef = useRef(false);
  useEffect(() => {
    if (referralAttemptedRef.current) return;
    referralAttemptedRef.current = true;
    // The bot's "Open campaign" button passes the param in the URL, not initData.
    const startParam = getStartParam() ?? new URLSearchParams(window.location.search).get("startapp") ?? undefined;
    const itemPrefix = ["item_", "campaign_"].find((p) => startParam?.startsWith(p));
    if (startParam && itemPrefix) {
      const itemId = startParam.slice(itemPrefix.length).trim();
      if (itemId) setRoute({ screen: "itemDetail", itemId });
      return;
    }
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
        const data = (await res.json()) as { item?: Record<string, unknown> };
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

  // Memoized so React.memo(ItemCard) rows only re-render when data changes.
  const items: Item[] = useMemo(
    () =>
      rawItems.map((item) => ({
        ...item,
        priceToman: item.ticketPriceToman ?? Math.round(item.priceUsd * usdToTomanRate),
        watchlisted: watchlistedIds.has(item.id),
      })),
    [rawItems, usdToTomanRate, watchlistedIds],
  );

  const watchlistItems: Item[] = useMemo(
    () =>
      [...rawItems, ...watchlistExtraItems.filter((e) => !rawItems.some((r) => r.id === e.id))].map((item) => ({
        ...item,
        priceToman: item.ticketPriceToman ?? Math.round(item.priceUsd * usdToTomanRate),
        watchlisted: watchlistedIds.has(item.id),
      })),
    [rawItems, watchlistExtraItems, usdToTomanRate, watchlistedIds],
  );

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

  const watchlistedIdsRef = useRef(watchlistedIds);
  watchlistedIdsRef.current = watchlistedIds;
  const toggleWatchlist = useCallback((id: string) => {
    const isCurrentlyWatchlisted = watchlistedIdsRef.current.has(id);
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
  }, []);

  const selectItem = useCallback(
    (itemId: string) => setRoute({ screen: "itemDetail", itemId }),
    [],
  );

  function renderTabContent() {
    switch (activeTab) {
      case "feed":
        return (
          <Feed
            items={items}
            loading={itemsLoading}
            error={itemsError}
            onToggleWatchlist={toggleWatchlist}
            onSelectItem={selectItem}
            onViewDraw={(itemId) => setRoute({ screen: "draw", itemId })}
            onRefresh={() => void loadItems(true, true)}
          />
        );
      case "tickets":
        return (
          <MyTickets
            onSelectItem={selectItem}
            onViewDraw={(itemId) => setRoute({ screen: "draw", itemId })}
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
            onSelectItem={selectItem}
            onNavigateToFeed={() => setActiveTab("feed")}
            onRefresh={() => void loadItems(true, true)}
          />
        );
      case "wallet":
        return (
          <Wallet
            onTopUp={() => setRoute({ screen: "topup", methodId: "manual" })}
            onSelectMethod={(methodId) => setRoute({ screen: "topup", methodId })}
            onStarsComplete={handleTopUpComplete}
            initialSheet={walletSheet}
            onInitialSheetUsed={() => setWalletSheet(undefined)}
          />
        );
      case "profile":
        return (
          <Settings
            onOpenReferral={() => setRoute({ screen: "referral" })}
            onOpenKyc={() => setRoute({ screen: "kyc" })}
            onOpenSponsor={() => setRoute({ screen: "sponsor" })}
            onReplayTutorial={() => setOnboardingMode("replay")}
            onOpenWallet={() => setActiveTab("wallet")}
            onAddMoney={() => { setWalletSheet("topup"); setActiveTab("wallet"); }}
            onTakeOut={() => { setWalletSheet("withdraw"); setActiveTab("wallet"); }}
          />
        );
    }
  }

  return (
    <div className="app-shell">
      <main className="app-content">
        {/* Keyed so that navigating away clears a failed screen. */}
        <ScreenErrorBoundary
          key={route.screen === "tabs" ? `tabs:${activeTab}` : route.screen}
          onBack={() => {
            setRoute({ screen: "tabs" });
            setActiveTab("feed");
          }}
        >
        <Suspense fallback={<ScreenFallback />}>
        {route.screen === "itemDetail" && (
          <ItemDetail
            itemId={route.itemId}
            watchlisted={watchlistedIds.has(route.itemId)}
            onToggleWatchlist={toggleWatchlist}
            onBack={() => setRoute({ screen: "tabs" })}
            onPurchased={(data) =>
              setRoute({ screen: "share", variant: "purchase", itemTitle: data.itemTitle, imageUrl: data.imageUrl, oddsDenominator: data.oddsDenominator })
            }
            onOpenSponsor={(username, summary) =>
              setRoute({ screen: "sponsorProfile", username, summary, returnItemId: route.itemId })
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
        {route.screen === "sponsor" && <SponsorHub onBack={() => setRoute({ screen: "tabs" })} />}
        {route.screen === "sponsorProfile" && (
          <SponsorProfile
            username={route.username}
            summary={route.summary}
            onBack={() =>
              setRoute(
                route.returnItemId
                  ? { screen: "itemDetail", itemId: route.returnItemId }
                  : { screen: "tabs" },
              )
            }
            onSelectItem={selectItem}
          />
        )}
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
        </Suspense>
        </ScreenErrorBoundary>
      </main>
      {route.screen === "tabs" && <BottomTabBar active={activeTab} onChange={(tab) => { setWalletSheet(undefined); setActiveTab(tab); }} />}
      {onboardingMode && (
        <Suspense fallback={null}>
          <Onboarding onClose={handleOnboardingClose} />
        </Suspense>
      )}
      {bonusDetails && (
        <Suspense fallback={null}>
        <FirstChargeBonus
          topUpUsd={bonusDetails.topUpUsd}
          bonusUsd={bonusDetails.bonusUsd}
          onContinue={() => setBonusDetails(null)}
        />
        </Suspense>
      )}
    </div>
  );
}


function mapRawItem(entry: unknown): FetchedItem {
  const raw: Record<string, unknown> =
    entry && typeof entry === "object" ? (entry as Record<string, unknown>) : {};
  const priceUsd = Number(raw.priceUsd ?? 1);
  return {
    id: String(raw.id ?? ""),
    title: typeof raw.title === "string" ? raw.title : "",
    description: typeof raw.description === "string" ? raw.description : undefined,
    imageUrl: typeof raw.imageUrl === "string" ? raw.imageUrl : undefined,
    priceUsd,
    ticketPriceToman: raw.ticketPriceToman != null ? Number(raw.ticketPriceToman) : undefined,
    oddsDenominator: Number(raw.oddsDenominator ?? raw.ticketsTotal ?? 100),
    timeLeftLabel: "",
    endsAt: Number(raw.endsAt ?? Date.now()),
    ticketsSold: Number(raw.ticketsSold ?? 0),
    ticketsTotal: Number(raw.ticketsTotal ?? 100),
    isPaused: typeof raw.isPaused === "boolean" ? raw.isPaused : undefined,
    status: typeof raw.status === "string" ? raw.status : undefined,
    valueUsd: raw.valueUsd != null ? Number(raw.valueUsd) : undefined,
    rerollThreshold: raw.rerollThreshold != null ? Number(raw.rerollThreshold) : undefined,
    drawSeedHash: typeof raw.drawSeedHash === "string" ? raw.drawSeedHash : undefined,
    category: typeof raw.category === "string" && raw.category ? raw.category : undefined,
    sponsor: normalizeItemSponsor(raw.sponsor),
    escrowed: normalizeEscrowed(raw),
  };
}
