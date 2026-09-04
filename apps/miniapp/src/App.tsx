import { useState } from "react";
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
import { Outcome, type OutcomeVariant } from "@/screens/Outcome";
import { ShareCard, type ShareCardVariant } from "@/screens/ShareCard";

// Navigation: bottom tabs (Feed/Watchlist/Wallet/Profile) plus a lightweight stack for screens
// that sit outside the tab bar. Profile renders Settings (screen 20), which links out to Referral
// (5) and KYC (10); Wallet links out to TopUpDetail (9), whose IRR flow's CTA stands in for "came
// back from the gateway having completed a first payment" and triggers the FirstChargeBonus modal
// (11) as a scaffold trigger. Outcome (12) and ShareCard (13) have no natural trigger yet (no
// backend draw-resolution/purchase events to hang off of), so — same as Draw (screen 3), which was
// already unreachable from the UI before this batch — they're reachable via dev-only preview
// buttons on ItemDetail, clearly marked, until a real event exists to replace them.
type Route =
  | { screen: "tabs" }
  | { screen: "itemDetail"; itemId: string }
  | { screen: "draw" }
  | { screen: "referral" }
  | { screen: "kyc" }
  | { screen: "topup"; methodId: TopUpMethodId }
  | { screen: "outcome"; variant: OutcomeVariant }
  | { screen: "share"; variant: ShareCardVariant };

export function App() {
  const [activeTab, setActiveTab] = useState<TabKey>("feed");
  const [route, setRoute] = useState<Route>({ screen: "tabs" });
  const [showBonus, setShowBonus] = useState(false);

  function renderTabContent() {
    switch (activeTab) {
      case "feed":
        return (
          <Feed
            onSelectItem={(itemId) => setRoute({ screen: "itemDetail", itemId })}
          />
        );
      case "watchlist":
        return (
          <Watchlist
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
            onPreviewOutcome={(variant) => setRoute({ screen: "outcome", variant })}
            onPreviewShare={(variant) => setRoute({ screen: "share", variant })}
          />
        )}
        {route.screen === "draw" && <Draw onBack={() => setRoute({ screen: "tabs" })} />}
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
          <Outcome
            variant={route.variant}
            yourTickets={5}
            refundUsd={5}
            ticketsSold={410}
            ticketsNeeded={740}
            originalOddsDenominator={850}
            newOddsDenominator={410}
            onBack={() => setRoute({ screen: "tabs" })}
          />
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
