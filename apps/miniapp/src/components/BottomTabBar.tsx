import { IconHome2, IconHeart, IconWallet, IconUser } from "@tabler/icons-react";
import styles from "./BottomTabBar.module.css";

// Feed / Watchlist / Wallet / Profile — see design.md "Approved Patterns" (screen 1).
// Icon set: Tabler outline throughout. Active = text-primary, inactive = text-muted.
export type TabKey = "feed" | "watchlist" | "wallet" | "profile";

const TABS: Array<{ key: TabKey; label: string; Icon: typeof IconHome2 }> = [
  { key: "feed", label: "Feed", Icon: IconHome2 },
  { key: "watchlist", label: "Watchlist", Icon: IconHeart },
  { key: "wallet", label: "Wallet", Icon: IconWallet },
  { key: "profile", label: "Profile", Icon: IconUser },
];

interface BottomTabBarProps {
  active: TabKey;
  onChange: (tab: TabKey) => void;
}

export function BottomTabBar({ active, onChange }: BottomTabBarProps) {
  return (
    <nav className={styles.bar} aria-label="Primary">
      {TABS.map(({ key, label, Icon }) => {
        const isActive = key === active;
        return (
          <button
            key={key}
            type="button"
            className={styles.tab}
            data-active={isActive}
            onClick={() => onChange(key)}
            aria-current={isActive ? "page" : undefined}
          >
            <Icon size={22} stroke={1.75} />
            <span className={styles.label}>{label}</span>
          </button>
        );
      })}
    </nav>
  );
}
