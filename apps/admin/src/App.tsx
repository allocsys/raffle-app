import { useCallback, useEffect, useRef, lazy, Suspense, useState } from "react";
import { useAuth } from "@/lib/auth";
import { AdminNav } from "@/components/AdminNav";
import { Login } from "@/screens/Login";
import { Overview } from "@/screens/Overview";
import { useHashRoute } from "@/lib/route";

// Code-splitting (item 19): Overview/Login are landing screens and stay
// eager; the rest load on first navigation.
const Listings = lazy(() => import("@/screens/Listings").then((m) => ({ default: m.Listings })));
const Users = lazy(() => import("@/screens/Users").then((m) => ({ default: m.Users })));
const System = lazy(() => import("@/screens/System").then((m) => ({ default: m.System })));
const ReviewsHub = lazy(() => import("@/screens/ReviewsHub").then((m) => ({ default: m.ReviewsHub })));
const ListingForm = lazy(() => import("@/screens/ListingForm").then((m) => ({ default: m.ListingForm })));

function ScreenFallback() {
  return (
    <div role="status" aria-label="Loading">
      <div className="skeleton" style={{ height: 52, marginBottom: 18 }} />
      <div className="stat-grid">
        {[0, 1, 2, 3].map((i) => <div key={i} className="skeleton" style={{ height: 118 }} />)}
      </div>
    </div>
  );
}
import type { Listing } from "@/lib/listings";
import { fetchListings, pauseListing, resumeListing, endListing, deleteListing, cloneListing, setListingFeatured } from "@/lib/itemsApi";
import { fetchStats, type PlatformStats } from "@/lib/reviewsApi";
import { hubPendingCounts, pendingTotal } from "@/lib/charts";
import { IdempotencyAttempt } from "@/lib/management";
import { ConfirmDialog, ToastProvider, useToast } from "@/components/feedback";

// Mirrors apps/miniapp/src/App.tsx's lightweight state-based Route type — no react-router in
// either app's deps. Unauthenticated -> Login (screen 14). Authenticated -> AdminNav + tab content
// (Overview/Listings/Settings, screens 16/17/18), with the listing form (screen 15) overlaying for
// create/edit on top of whichever tab is active underneath.
//
// Listings come from GET /admin/items — this component owns fetching the list and refetches after any create/edit/
// pause/delete rather than trying to patch local state to match the server's derived fields
// (status collapsing, tickets_sold, etc.) by hand.
type FormRoute = { open: false } | { open: true; listing: Listing | null };

export function App() {
  return (
    <ToastProvider>
      <AppInner />
    </ToastProvider>
  );
}

function AppInner() {
  const toast = useToast();
  const { isAuthenticated, isRestoringSession, token } = useAuth();
  const { route, navigate, blocked, discard, stay } = useHashRoute();
  const activeTab = route.tab;
  const [listings, setListings] = useState<Listing[]>([]);
  const [isLoadingListings, setIsLoadingListings] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [formRoute, setFormRoute] = useState<FormRoute>({ open: false });
  const [deleteTarget, setDeleteTarget] = useState<Listing | null>(null);
  const [pauseTarget, setPauseTarget] = useState<Listing | null>(null);
  const [cloneTarget, setCloneTarget] = useState<Listing | null>(null);
  const [cloneBusy, setCloneBusy] = useState(false);
  // Ref, not state: blocks a second tap before React re-renders.
  const cloneInFlight = useRef(false);
  // One key per source listing until a clone succeeds, so a retry after a timeout replays.
  const cloneAttempts = useRef(new Map<string, IdempotencyAttempt>());
  const [endTarget, setEndTarget] = useState<Listing | null>(null);
  // Stats live here so the nav pending badge and Overview share one fetch;
  // refreshed on tab change (e.g. after clearing review queues).
  const [stats, setStats] = useState<PlatformStats | null>(null);
  const [statsError, setStatsError] = useState<string | null>(null);

  const loadSeq = useRef(0);
  const loadStats = useCallback((authToken: string) => {
    const seq = ++loadSeq.current;
    fetchStats(authToken)
      .then((loaded) => { if (seq === loadSeq.current) { setStats(loaded); setStatsError(null); } })
      .catch((err: Error) => { if (seq === loadSeq.current) setStatsError(err.message || "Couldn't load platform stats."); });
  }, []);

  const listingsSeq = useRef(0);
  const loadListings = useCallback((authToken: string, background = false) => {
    const seq = ++listingsSeq.current;
    if (!background) {
      setIsLoadingListings(true);
      setLoadError(null);
    }
    fetchListings(authToken)
      .then((loaded) => { if (seq === listingsSeq.current) setListings(loaded); })
      .catch((err: Error) => { if (seq === listingsSeq.current && !background) setLoadError(err.message || "Couldn't load listings."); })
      .finally(() => { if (seq === listingsSeq.current) setIsLoadingListings(false); });
  }, []);

  useEffect(() => {
    if (!token) return; // still restoring the session — re-runs once it's ready
    loadListings(token);
    loadStats(token);
  }, [token, loadListings, loadStats]);

  useEffect(() => {
    if (token) loadStats(token);
  }, [activeTab, token, loadStats]);

  // Light polling + focus refetch (item 28): badge/stats/listings stay fresh
  // while the panel is open, without hammering -- 60s, visible-only, and
  // TTL caches absorb focus bursts.
  useEffect(() => {
    if (!token) return;
    const refresh = () => {
      if (document.visibilityState !== "visible") return;
      loadStats(token);
      loadListings(token, true);
    };
    const interval = setInterval(refresh, 60_000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(interval);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [token, loadStats, loadListings]);

  // Avoid flashing the login form while a stored session token is still being checked against
  // GET /admin/auth/me (apps/admin/src/lib/auth.tsx) on first load.
  if (isRestoringSession) {
    return (
      <div className="admin-shell">
        <div className="admin-content" role="status" aria-label="Restoring session">
          <div className="skeleton" style={{ height: 52, marginBottom: 18 }} />
          <div className="stat-grid">
            {[0, 1, 2, 3].map((i) => <div key={i} className="skeleton" style={{ height: 118 }} />)}
          </div>
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    return (
      <div className="admin-shell">
        <div className="admin-content">
          <Login />
        </div>
      </div>
    );
  }

  function handleTogglePause(id: string) {
    const listing = listings.find((l) => l.id === id);
    if (listing && listing.status === "active") {
      setPauseTarget(listing); // pausing stops sales — confirm first
      return;
    }
    void doTogglePause(id);
  }

  async function doTogglePause(id: string) {
    if (!token) return;
    setActionError(null);
    try {
      const listing = listings.find((l) => l.id === id);
      const updated = listing?.status === "paused"
        ? await resumeListing(token, id)
        : await pauseListing(token, id);
      if (updated) setListings((prev) => prev.map((l) => (l.id === id ? updated : l)));
      else loadListings(token);
      setPauseTarget(null);
      toast("success", listing?.status === "paused" ? "Listing resumed." : "Listing paused.");
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Couldn't pause/resume listing.");
    }
  }

  function handleDeleteListing(id: string) {
    setDeleteTarget(listings.find((l) => l.id === id) ?? null);
  }

  async function confirmDeleteListing() {
    if (!token || !deleteTarget) return;
    setActionError(null);
    try {
      await deleteListing(token, deleteTarget.id);
      setListings((prev) => prev.filter((l) => l.id !== deleteTarget.id));
      toast("success", "Listing deleted.");
      setDeleteTarget(null);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Couldn't delete listing.";
      toast("error", message);
      setDeleteTarget(null);
    }
  }

  function handleEditListing(id: string) {
    const listing = listings.find((l) => l.id === id) ?? null;
    setFormRoute({ open: true, listing });
  }

  function handleNewListing() {
    setFormRoute({ open: true, listing: null });
  }

  function handleCloneListing(id: string) {
    setCloneTarget(listings.find((l) => l.id === id) ?? null);
  }

  async function confirmCloneListing() {
    if (!token || !cloneTarget || cloneInFlight.current) return;
    cloneInFlight.current = true;
    setCloneBusy(true);
    const attempt = cloneAttempts.current.get(cloneTarget.id) ?? new IdempotencyAttempt();
    cloneAttempts.current.set(cloneTarget.id, attempt);
    try {
      const created = await cloneListing(token, cloneTarget.id, attempt.current());
      attempt.invalidate();
      setListings((prev) => [created, ...prev.filter((l) => l.id !== created.id)]);
      toast("success", `Cloned as "${created.title}".`);
      setCloneTarget(null);
    } catch (err) {
      toast("error", err instanceof Error ? err.message : "Couldn't clone listing.");
      setCloneTarget(null);
    } finally {
      cloneInFlight.current = false;
      setCloneBusy(false);
    }
  }

  function handleEndListing(id: string) {
    setEndTarget(listings.find((l) => l.id === id) ?? null);
  }

  async function confirmEndListing() {
    if (!token || !endTarget) return;
    try {
      const { listing: updated, outcome } = await endListing(token, endTarget.id);
      if (updated) setListings((prev) => prev.map((l) => (l.id === endTarget.id ? updated : l)));
      else loadListings(token);
      toast("success", outcome ? `Listing ended: ${outcome}.` : "Listing ended.");
      setEndTarget(null);
      loadStats(token);
    } catch (err) {
      toast("error", err instanceof Error ? err.message : "Couldn't end listing.");
      setEndTarget(null);
    }
  }

  async function handleToggleFeatured(id: string, isFeatured: boolean) {
    if (!token) return;
    try {
      const updated = await setListingFeatured(token, id, isFeatured);
      setListings((prev) => prev.map((l) => (l.id === id ? updated : l)));
      toast("success", isFeatured ? "Listing featured in the feed." : "Listing unfeatured.");
    } catch (err) {
      toast("error", err instanceof Error ? err.message : "Couldn't update featured state.");
    }
  }

  function handleListingSaved() {
    toast("success", "Listing saved.");
    setFormRoute({ open: false });
    if (token) loadListings(token);
  }

  function renderTabContent() {
    // Reviews/System do not depend on listings; a listings failure must not
    // block manual top-up/withdrawal/KYC review.
    if (activeTab === "reviews")
      return (
        <ReviewsHub
          section={route.review}
          onSectionChange={(review) => navigate({ review })}
          pending={
            stats
              ? {
                  topups: stats.pendingTopups,
                  withdrawals: stats.pendingWithdrawals,
                  kyc: stats.pendingKyc,
                  sponsors: hubPendingCounts(stats).sponsors,
                  campaigns: hubPendingCounts(stats).campaignsTotal,
                }
              : null
          }
        />
      );
    if (activeTab === "users") return <Users />;
    if (activeTab === "system") return <System section={route.system} onSectionChange={(system) => navigate({ system })} />;
    // Overview runs on stats, so a slow or failed listings load doesn't block it.
    if (activeTab === "overview")
      return (
        <Overview
          listings={isLoadingListings || loadError ? null : listings}
          stats={stats}
          statsError={statsError}
          onRetryStats={() => token && loadStats(token)}
          onOpenQueue={(review) => navigate({ tab: "reviews", review })}
          onNewListing={handleNewListing}
        />
      );
    if (isLoadingListings) {
      return (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }} role="status" aria-label="Loading listings">
          {[0, 1, 2].map((i) => (
            <div key={i} className="skeleton" style={{ height: 84 }} />
          ))}
        </div>
      );
    }
    if (loadError) {
      return (
        <div className="empty-state" role="alert">
          <p style={{ fontSize: 14, color: "var(--danger-text)", fontWeight: 600, margin: "0 0 14px" }}>{loadError}</p>
          <button className="btn btn-gold" onClick={() => token && loadListings(token)}>
            Retry
          </button>
        </div>
      );
    }

    switch (activeTab) {
      case "listings":
        return (
          <Listings
            listings={listings}
            onEditListing={handleEditListing}
            onTogglePause={handleTogglePause}
            onEndListing={handleEndListing}
            onDeleteListing={handleDeleteListing}
            onCloneListing={handleCloneListing}
            onToggleFeatured={handleToggleFeatured}
            onNewListing={handleNewListing}
          />
        );
      default:
        return null;
    }
  }

  return (
    <div className="admin-shell">
      <AdminNav active={activeTab} onChange={(tab) => navigate({ tab })} pendingCount={stats ? pendingTotal(stats) + hubPendingCounts(stats).total : null} />
      <main className="admin-content screen-enter" key={formRoute.open ? "form" : activeTab}>
        <Suspense fallback={<ScreenFallback />}>
        {formRoute.open ? (
          <ListingForm
            listing={formRoute.listing}
            onSaved={handleListingSaved}
            onCancel={() => setFormRoute({ open: false })}
          />
        ) : (
          <>
            {actionError && (
              <p className="alert-error" role="alert" style={{ margin: "0 0 14px" }}>{actionError}</p>
            )}
            {renderTabContent()}
          </>
        )}
              </Suspense>
      </main>
      {blocked && (
        <ConfirmDialog
          request={{
            title: "Discard unsaved changes?",
            body: "Your edits haven't been saved and will be lost.",
            confirmLabel: "Discard changes",
            danger: true,
          }}
          onCancel={stay}
          onConfirm={discard}
        />
      )}
      {deleteTarget && (
        <ConfirmDialog
          request={{
            title: "Delete this listing?",
            body: `"${deleteTarget.title}" will be permanently deleted, with any tickets and campaign history. This can't be undone.`,
            confirmLabel: "Delete",
            danger: true,
          }}
          onCancel={() => setDeleteTarget(null)}
          onConfirm={() => void confirmDeleteListing()}
        />
      )}
      {pauseTarget && (
        <ConfirmDialog
          request={{
            title: "Pause this listing?",
            body: `"${pauseTarget.title}" will stop selling tickets until you resume it. Existing tickets stay valid.`,
            confirmLabel: "Pause listing",
            danger: true,
          }}
          onCancel={() => setPauseTarget(null)}
          onConfirm={() => void doTogglePause(pauseTarget.id)}
        />
      )}
      {cloneTarget && (
        <ConfirmDialog
          request={{
            title: "Clone this listing?",
            body: `Creates a fresh copy of "${cloneTarget.title}" with the same economics, 0 tickets sold and a new draw seed. The original is untouched.`,
            confirmLabel: "Clone listing",
          }}
          busy={cloneBusy}
          onCancel={() => setCloneTarget(null)}
          onConfirm={() => void confirmCloneListing()}
        />
      )}
      {endTarget && (
        <ConfirmDialog
          request={{
            title: "End this listing now?",
            body: `"${endTarget.title}" ends immediately: if the reroll threshold is met the draw runs, otherwise ticket holders are refunded. This can't be undone.`,
            confirmLabel: "End listing",
            danger: true,
          }}
          onCancel={() => setEndTarget(null)}
          onConfirm={() => void confirmEndListing()}
        />
      )}
    </div>
  );
}
