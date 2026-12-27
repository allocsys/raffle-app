// Admin shell header (27 Dec 2026 redesign): ticket-stub brand mark matching
// the Mini App, pill nav with icons, pending-review badge on Reviews, user
// chip + sign out. Sticky; nav scrolls horizontally on phones so every tab
// stays reachable at 44px targets.
import { IconChartBar, IconList, IconLogout, IconSettings, IconTicket, IconInbox } from "@tabler/icons-react";
import { useAuth } from "@/lib/auth";

export type AdminTab = "overview" | "listings" | "reviews" | "settings";

interface AdminNavProps {
  active: AdminTab;
  onChange: (tab: AdminTab) => void;
  /** Pending top-ups + withdrawals + KYC; badge hidden at 0/unknown. */
  pendingCount?: number;
}

const TABS: Array<{ key: AdminTab; label: string; icon: typeof IconChartBar }> = [
  { key: "overview", label: "Overview", icon: IconChartBar },
  { key: "listings", label: "Listings", icon: IconList },
  { key: "reviews", label: "Reviews", icon: IconInbox },
  { key: "settings", label: "Settings", icon: IconSettings },
];

export function AdminNav({ active, onChange, pendingCount = 0 }: AdminNavProps) {
  const { admin, logout } = useAuth();
  const name = admin?.username ?? admin?.email ?? "";

  return (
    <header className="admin-header">
      <div className="admin-header-inner">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            <IconTicket size={21} stroke={2} />
          </span>
          <span>
            <span className="brand-name">Raffle</span>
            <br />
            <span className="brand-sub">Admin</span>
          </span>
        </div>

        <nav className="admin-nav" aria-label="Admin sections">
          {TABS.map((tab) => {
            const Icon = tab.icon;
            const isActive = tab.key === active;
            return (
              <button
                key={tab.key}
                className="nav-tab"
                aria-current={isActive ? "page" : undefined}
                onClick={() => onChange(tab.key)}
              >
                <Icon size={17} stroke={2} aria-hidden="true" />
                <span>{tab.label}</span>
                {tab.key === "reviews" && pendingCount > 0 && (
                  <span className="nav-badge" aria-label={`${pendingCount} pending`}>
                    {pendingCount > 99 ? "99+" : pendingCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          {name && (
            <span className="user-chip">
              <span className="user-avatar" aria-hidden="true">
                {name.slice(0, 1).toUpperCase()}
              </span>
              <span>{name}</span>
            </span>
          )}
          <button className="btn btn-ghost" onClick={logout} style={{ padding: "10px 12px" }}>
            <IconLogout size={16} stroke={2} aria-hidden="true" />
            Sign out
          </button>
        </div>
      </div>
    </header>
  );
}
