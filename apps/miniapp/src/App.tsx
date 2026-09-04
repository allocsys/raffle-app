import { useState } from "react";
import { BottomTabBar, type TabKey } from "@/components/BottomTabBar";
import { Feed } from "@/screens/Feed";
import { Watchlist } from "@/screens/Watchlist";
import { Wallet } from "@/screens/Wallet";
import { ItemDetail } from "@/screens/ItemDetail";
import { Draw } from "@/screens/Draw";

// Navigation: bottom tabs (Feed/Watchlist/Wallet/Profile) plus a lightweight stack for
// item detail / draw reveal, which sit outside the tab bar. Profile has no destination screen
// yet (Batch 5, screen 20 designed but not built) so it still shows a placeholder.
type Route = { screen: "tabs" } | { screen: "itemDetail"; itemId: string } | { screen: "draw" };

export function App() {
  const [activeTab, setActiveTab] = useState<TabKey>("feed");
  const [route, setRoute] = useState<Route>({ screen: "tabs" });

  function renderTabContent() {
    switch (activeTab) {
      case "feed":
        return <Feed onSelectItem={(itemId) => setRoute({ screen: "itemDetail", itemId })} />;
      case "watchlist":
        return (
          <Watchlist
            onSelectItem={(itemId) => setRoute({ screen: "itemDetail", itemId })}
            onNavigateToFeed={() => setActiveTab("feed")}
          />
        );
      case "wallet":
        return <Wallet />;
      case "profile":
        return (
          <p style={{ color: "var(--text-secondary)" }}>
            Profile / settings — designed (screen 20) but not yet built (Batch 5)
          </p>
        );
    }
  }

  return (
    <div className="app-shell">
      <main className="app-content">
        {route.screen === "itemDetail" && (
          <ItemDetail itemId={route.itemId} onBack={() => setRoute({ screen: "tabs" })} />
        )}
        {route.screen === "draw" && <Draw onBack={() => setRoute({ screen: "tabs" })} />}
        {route.screen === "tabs" && renderTabContent()}
      </main>
      {route.screen === "tabs" && <BottomTabBar active={activeTab} onChange={setActiveTab} />}
    </div>
  );
}
