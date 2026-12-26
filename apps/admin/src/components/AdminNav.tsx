// Top page nav shared by the authenticated admin shell. See design.md screen 16 pattern notes:
// pill tabs, active tab uses underline + text-primary weight-500 (not the bg-accent pill fill used
// by consumer tabs on screens 9/10) — dense admin chrome gets its own, quieter tab treatment.
import { useAuth } from "@/lib/auth";

export type AdminTab = "overview" | "listings" | "reviews" | "settings";

interface AdminNavProps {
  active: AdminTab;
  onChange: (tab: AdminTab) => void;
}

const TABS: Array<{ key: AdminTab; label: string }> = [
  { key: "overview", label: "Overview" },
  { key: "listings", label: "Listings" },
  { key: "reviews", label: "Reviews" },
  { key: "settings", label: "Settings" },
];

export function AdminNav({ active, onChange }: AdminNavProps) {
  const { admin, logout } = useAuth();

  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        borderBottom: "1px solid var(--border)",
        padding: "0 20px",
        background: "var(--surface-2)",
      }}
    >
      <nav style={{ display: "flex", gap: 24 }}>
        {TABS.map((tab) => {
          const isActive = tab.key === active;
          return (
            <button
              key={tab.key}
              onClick={() => onChange(tab.key)}
              style={{
                background: "none",
                border: "none",
                borderBottom: isActive ? "2px solid var(--text-primary)" : "2px solid transparent",
                padding: "14px 0",
                fontSize: 14,
                fontWeight: isActive ? 500 : 400,
                color: isActive ? "var(--text-primary)" : "var(--text-secondary)",
              }}
            >
              {tab.label}
            </button>
          );
        })}
      </nav>
      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        <span style={{ fontSize: 13, color: "var(--text-muted)" }}>{admin?.username ?? admin?.email}</span>
        <button
          onClick={logout}
          style={{
            background: "none",
            border: "none",
            fontSize: 13,
            color: "var(--text-secondary)",
          }}
        >
          Sign out
        </button>
      </div>
    </div>
  );
}
