import { useEffect, useState } from "react";
import { useAuth } from "@/lib/auth";
import { AdminNav, type AdminTab } from "@/components/AdminNav";
import { Login } from "@/screens/Login";
import { Overview } from "@/screens/Overview";
import { Listings } from "@/screens/Listings";
import { Settings } from "@/screens/Settings";
import { Reviews } from "@/screens/Reviews";
import { ListingForm } from "@/screens/ListingForm";
import type { Listing } from "@/lib/listings";
import { fetchListings, togglePauseListing, deleteListing } from "@/lib/itemsApi";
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
  const [activeTab, setActiveTab] = useState<AdminTab>("overview");
  const [listings, setListings] = useState<Listing[]>([]);
  const [isLoadingListings, setIsLoadingListings] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [formRoute, setFormRoute] = useState<FormRoute>({ open: false });
  const [deleteTarget, setDeleteTarget] = useState<Listing | null>(null);

  function loadListings(authToken: string) {
    setIsLoadingListings(true);
    setLoadError(null);
    fetchListings(authToken)
      .then(setListings)
      .catch((err: Error) => setLoadError(err.message || "Couldn't load listings."))
      .finally(() => setIsLoadingListings(false));
  }

  useEffect(() => {
    if (!token) return; // still restoring the session — re-runs once it's ready
    loadListings(token);
  }, [token]);

  // Avoid flashing the login form while a stored session token is still being checked against
  // GET /admin/auth/me (apps/admin/src/lib/auth.tsx) on first load.
  if (isRestoringSession) {
    return <div className="admin-shell" />;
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

  async function handleTogglePause(id: string) {
    if (!token) return;
    setActionError(null);
    try {
      const updated = await togglePauseListing(token, id);
      setListings((prev) => prev.map((l) => (l.id === id ? updated : l)));
      toast("success", updated.status === "paused" ? "Listing paused." : "Listing resumed.");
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
      setActionError(message);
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

  function handleListingSaved() {
    toast("success", "Listing saved.");
    setFormRoute({ open: false });
    if (token) loadListings(token);
  }

  function renderTabContent() {
    // Reviews/Settings do not depend on listings; a listings failure must not
    // block manual top-up/withdrawal/KYC review.
    if (activeTab === "reviews") return <Reviews />;
    if (activeTab === "settings") return <Settings />;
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
        <div role="alert" style={{ textAlign: "center", padding: "36px 20px", border: "1px solid var(--border)", borderRadius: "var(--radius-card)", background: "var(--surface-2)" }}>
          <p style={{ fontSize: 14, color: "var(--danger)", margin: "0 0 14px" }}>{loadError}</p>
          <button
            onClick={() => token && loadListings(token)}
            style={{ background: "var(--accent)", color: "var(--on-accent)", border: "none", borderRadius: "var(--radius-sm)", padding: "10px 18px", fontSize: 13, fontWeight: 700, minHeight: 44, cursor: "pointer" }}
          >
            Retry
          </button>
        </div>
      );
    }

    switch (activeTab) {
      case "overview":
        return (
          <Overview
            listings={listings}
            onEditListing={handleEditListing}
            onTogglePause={handleTogglePause}
            onDeleteListing={handleDeleteListing}
            onNewListing={handleNewListing}
          />
        );
      case "listings":
        return (
          <Listings
            listings={listings}
            onEditListing={handleEditListing}
            onTogglePause={handleTogglePause}
            onDeleteListing={handleDeleteListing}
            onNewListing={handleNewListing}
          />
        );
      default:
        return null;
    }
  }

  return (
    <div className="admin-shell">
      <AdminNav active={activeTab} onChange={setActiveTab} />
      <main className="admin-content">
        {formRoute.open ? (
          <ListingForm
            listing={formRoute.listing}
            onSaved={handleListingSaved}
            onCancel={() => setFormRoute({ open: false })}
          />
        ) : (
          <>
            {actionError && (
              <p style={{ fontSize: 13, color: "var(--danger)", margin: "0 0 12px" }}>{actionError}</p>
            )}
            {renderTabContent()}
          </>
        )}
      </main>
      {deleteTarget && (
        <ConfirmDialog
          request={{
            title: "Delete this listing?",
            body: `"${deleteTarget.title}" will be permanently deleted. This can't be undone.`,
            confirmLabel: "Delete",
            danger: true,
          }}
          onCancel={() => setDeleteTarget(null)}
          onConfirm={() => void confirmDeleteListing()}
        />
      )}
    </div>
  );
}
