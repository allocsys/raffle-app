import { useState } from "react";
import { BottomTabBar, type TabKey } from "@/components/BottomTabBar";

// Scaffold shell only — each tab currently renders a placeholder. Real screens (Marketplace feed,
// Watchlist, Wallet, Profile/Settings) get built out screen-by-screen per design.md's approved
// mockups; this just wires up navigation state and the design-system shell so screens have
// somewhere to plug in.
const PLACEHOLDER_COPY: Record<TabKey, string> = {
  feed: "Marketplace feed — screen 1",
  watchlist: "Watchlist — screen 8",
  wallet: "Wallet / top-up — screen 4",
  profile: "Profile / settings — not yet designed (Batch 5)",
};

export function App() {
  const [activeTab, setActiveTab] = useState<TabKey>("feed");

  return (
    <div className="app-shell">
      <main className="app-content">
        <p style={{ color: "var(--text-secondary)" }}>{PLACEHOLDER_COPY[activeTab]}</p>
      </main>
      <BottomTabBar active={activeTab} onChange={setActiveTab} />
    </div>
  );
}
