import { useState } from "react";
import { useAuth } from "@/lib/auth";
import { AdminNav, type AdminTab } from "@/components/AdminNav";
import { Login } from "@/screens/Login";
import { Overview } from "@/screens/Overview";
import { Listings } from "@/screens/Listings";
import { Settings } from "@/screens/Settings";
import { ListingForm } from "@/screens/ListingForm";
import { MOCK_LISTINGS, type Listing } from "@/lib/mockData";

// Mirrors apps/miniapp/src/App.tsx's lightweight state-based Route type — no react-router in
// either app's deps. Unauthenticated -> Login (screen 14). Authenticated -> AdminNav + tab content
// (Overview/Listings/Settings, screens 16/17/18), with the listing form (screen 15) overlaying for
// create/edit on top of whichever tab is active underneath.
type FormRoute = { open: false } | { open: true; listing: Listing | null };

export function App() {
  const { isAuthenticated, isRestoringSession } = useAuth();
  const [activeTab, setActiveTab] = useState<AdminTab>("overview");
  const [listings, setListings] = useState<Listing[]>(MOCK_LISTINGS);
  const [formRoute, setFormRoute] = useState<FormRoute>({ open: false });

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

  function handleTogglePause(id: string) {
    setListings((prev) =>
      prev.map((l) => {
        if (l.id !== id || l.status === "ended") return l;
        return { ...l, status: l.status === "active" ? "paused" : "active" };
      }),
    );
  }

  function handleEditListing(id: string) {
    const listing = listings.find((l) => l.id === id) ?? null;
    setFormRoute({ open: true, listing });
  }

  function handleNewListing() {
    setFormRoute({ open: true, listing: null });
  }

  function handleSaveListing(saved: Listing) {
    setListings((prev) => {
      const exists = prev.some((l) => l.id === saved.id);
      return exists ? prev.map((l) => (l.id === saved.id ? saved : l)) : [saved, ...prev];
    });
    setFormRoute({ open: false });
  }

  function renderTabContent() {
    switch (activeTab) {
      case "overview":
        return (
          <Overview
            listings={listings}
            onEditListing={handleEditListing}
            onTogglePause={handleTogglePause}
            onNewListing={handleNewListing}
          />
        );
      case "listings":
        return (
          <Listings
            listings={listings}
            onEditListing={handleEditListing}
            onTogglePause={handleTogglePause}
            onNewListing={handleNewListing}
          />
        );
      case "settings":
        return <Settings />;
    }
  }

  return (
    <div className="admin-shell">
      <AdminNav active={activeTab} onChange={setActiveTab} />
      <main className="admin-content">
        {formRoute.open ? (
          <ListingForm
            listing={formRoute.listing}
            onSave={handleSaveListing}
            onCancel={() => setFormRoute({ open: false })}
          />
        ) : (
          renderTabContent()
        )}
      </main>
    </div>
  );
}
