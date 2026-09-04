import { useState } from "react";
import { BottomTabBar, type TabKey } from "@/components/BottomTabBar";
import { Feed } from "@/screens/Feed";
import { Watchlist } from "@/screens/Watchlist";
import { Wallet } from "@/screens/Wallet";
import { ItemDetail } from "@/screens/ItemDetail";
import { Draw } from "@/screens/Draw";
import { Settings } from "@/screens/Settings";

// Navigation: bottom tabs (Feed/Watchlist/Wallet/Profile) plus a lightweight stack for
// item detail / draw reveal, which sit outside the tab bar. Profile now renders the Settings
// screen (20, Batch 5) — this closes the tab's prior dead end and is the language toggle's home.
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
        return <Settings />;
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
