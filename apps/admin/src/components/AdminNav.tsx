// Admin shell (27 Dec 2026 v2): brand + sign-out header row that never
// squeezes, desktop pill nav in the header, and a phone bottom tab bar
// (Overview/Listings/Reviews/Users/System) with safe-area padding and the
// pending badge always visible — fixes Joe's cramped-header screenshot.
import {
  IconChartBar,
  IconInbox,
  IconList,
  IconLogout,
  IconSettings,
  IconTicket,
  IconUsers,
} from "@tabler/icons-react";
import { useAuth } from "@/lib/auth";
import { badgeText, sanitizePendingCount } from "@/lib/charts";

export type AdminTab = "overview" | "listings" | "reviews" | "users" | "system";

interface AdminNavProps {
  active: AdminTab;
  onChange: (tab: AdminTab) => void;
  /** All pending review queues; badge hidden at 0.
   *  null/undefined = stats not loaded yet (no badge, no pending claim). */
  pendingCount?: number | null;
}

export const ADMIN_TABS: Array<{ key: AdminTab; label: string; icon: typeof IconChartBar }> = [
  { key: "overview", label: "Overview", icon: IconChartBar },
  { key: "listings", label: "Listings", icon: IconList },
  { key: "reviews", label: "Reviews", icon: IconInbox },
  { key: "users", label: "Users", icon: IconUsers },
  { key: "system", label: "System", icon: IconSettings },
];

export function badgeLabel(pendingCount: number | null | undefined): string | null {
  return badgeText(pendingCount);
}

export function AdminNav({ active, onChange, pendingCount }: AdminNavProps) {
  const { admin, logout } = useAuth();
  const name = admin?.username ?? admin?.email ?? "";
  const pending = sanitizePendingCount(pendingCount);
  const badge = badgeLabel(pending);

  const tabButton = (tab: (typeof ADMIN_TABS)[number], variant: "top" | "bottom") => {
    const Icon = tab.icon;
    const isActive = tab.key === active;
    return (
      <button
        key={`${variant}-${tab.key}`}
        className={variant === "top" ? "nav-tab" : "bottom-tab"}
        aria-current={isActive ? "page" : undefined}
        aria-label={tab.key === "reviews" && badge ? `Reviews, ${pending} pending` : tab.label}
        onClick={() => onChange(tab.key)}
      >
        {/* Badge is absolutely positioned over the icon: appearing counts never shift the tab. */}
        <span className="tab-icon-wrap">
          <Icon size={variant === "top" ? 17 : 21} stroke={2} aria-hidden="true" />
          {tab.key === "reviews" && badge && (
            <span className="nav-badge tab-badge" aria-hidden="true">{badge}</span>
          )}
        </span>
        <span>{tab.label}</span>
      </button>
    );
  };

  return (
    <>
      <header className="admin-header">
        <div className="admin-header-inner">
          <div className="brand">
            <span className="brand-mark" aria-hidden="true">
              <IconTicket size={21} stroke={2} />
            </span>
            <span>
              <span className="brand-name">Spinlet</span>
              <br />
              <span className="brand-sub">Admin</span>
            </span>
          </div>

          <nav className="admin-nav" aria-label="Admin sections">
            {ADMIN_TABS.map((tab) => tabButton(tab, "top"))}
          </nav>

          <div className="header-account">
            {name && (
              <span className="user-chip" title={name}>
                <span className="user-avatar" aria-hidden="true">
                  {name.slice(0, 1).toUpperCase()}
                </span>
                <span className="user-name">{name}</span>
              </span>
            )}
            <button className="btn btn-ghost sign-out-btn" onClick={logout}>
              <IconLogout size={16} stroke={2} aria-hidden="true" />
              <span>Sign out</span>
            </button>
          </div>
        </div>
      </header>

      <nav className="bottom-nav" aria-label="Admin sections">
        {ADMIN_TABS.map((tab) => tabButton(tab, "bottom"))}
      </nav>
    </>
  );
}
