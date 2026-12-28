import { IconHome2, IconHeart, IconTicket, IconWallet, IconUser } from "@tabler/icons-react";
import { useLanguage } from "@/lib/i18n";
import { haptic } from "@/lib/telegram";
import styles from "./BottomTabBar.module.css";

// Feed / Watchlist / Wallet / Profile — see design.md "Approved Patterns" (screen 1).
// Icon set: Tabler outline throughout. Active = text-primary, inactive = text-muted.
export type TabKey = "feed" | "watchlist" | "tickets" | "wallet" | "profile";

const TABS: Array<{ key: TabKey; Icon: typeof IconHome2 }> = [
  { key: "feed", Icon: IconHome2 },
  { key: "watchlist", Icon: IconHeart },
  { key: "tickets", Icon: IconTicket },
  { key: "wallet", Icon: IconWallet },
  { key: "profile", Icon: IconUser },
];

interface BottomTabBarProps {
  active: TabKey;
  onChange: (tab: TabKey) => void;
}

export function BottomTabBar({ active, onChange }: BottomTabBarProps) {
  const { strings } = useLanguage();
  return (
    <nav className={styles.bar} aria-label={strings.common.primaryNav}>
      {TABS.map(({ key, Icon }) => {
        const isActive = key === active;
        return (
          <button
            key={key}
            type="button"
            className={key === "tickets" ? `${styles.tab} ${styles.center}` : styles.tab}
            data-active={isActive}
            onClick={() => { haptic("select"); onChange(key); }}
            aria-current={isActive ? "page" : undefined}
          >
            {key === "tickets" ? (<span className={styles.bubble}><Icon size={24} stroke={1.75} /></span>) : (<span className={styles.icon}><Icon size={22} stroke={1.75} /></span>)}
            <span className={styles.label}>{strings.tabs[key]}</span>
          </button>
        );
      })}
    </nav>
  );
}
