// Screen 8 — Watchlist. Reuses the Feed's card pattern exactly per design.md; the only difference
// is the filtered dataset and the filled-heart affordance (handled inside ItemCard by
// `watchlisted`) plus an empty state per design.md's CDS empty-state convention.
//
// Items (and the watchlisted flag) come from the shared state lifted to App.tsx: the feed list
// plus individually fetched watchlisted items that are paused/ended/older than the feed page, so
// saved items do not silently disappear. Watchlist membership itself is persisted via
// GET/POST/DELETE /api/watchlist (see App.tsx).
import { IconHeart } from "@tabler/icons-react";
import { EmptyState, ErrorState, SkeletonList } from "@/components/ui";
import { sortFeedItems } from "@/lib/feed";
import { ItemCard, type Item } from "@/components/ItemCard";
import { useLanguage } from "@/lib/i18n";

interface WatchlistProps {
  items: Item[];
  loading: boolean;
  error: boolean;
  onToggleWatchlist: (id: string) => void;
  onSelectItem?: (id: string) => void;
  onNavigateToFeed?: () => void;
  onRefresh?: () => void;
}

export function Watchlist({ items, loading, error, onToggleWatchlist, onSelectItem, onNavigateToFeed, onRefresh }: WatchlistProps) {
  const { strings } = useLanguage();
  const watchlisted = sortFeedItems(items.filter((item) => item.watchlisted), "ending");

  return (
    <div className="screen-enter" style={{ display: "flex", flexDirection: "column", gap: 16, paddingTop: 16 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <h1 style={{ fontFamily: "var(--font-heading)", fontSize: 22, fontWeight: 700, color: "var(--text-1)", margin: 0 }}>
          {strings.watchlist.title}<span style={{ color: "var(--gold)" }}>.</span>
        </h1>
      </div>

      <div style={{ fontSize: 13, fontFamily: "var(--font-heading)", fontWeight: 600, color: "var(--text-2)", textTransform: "uppercase", letterSpacing: "0.05em" }}>
        {strings.watchlist.savedLabel}
      </div>

      {loading ? (
        <SkeletonList count={2} />
      ) : error ? (
        <ErrorState message={strings.watchlist.loadError} onRetry={onRefresh} />
      ) : watchlisted.length === 0 ? (
        <EmptyState
          icon={<IconHeart size={32} stroke={1.5} />}
          headline={strings.watchlist.emptyHeadline}
          body={strings.watchlist.emptyBody}
          actionLabel={strings.watchlist.browseFeed}
          onAction={onNavigateToFeed}
        />
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          {watchlisted.map((item) => (
            <ItemCard
              key={item.id}
              item={item}
              onSelect={onSelectItem}
              onToggleWatchlist={onToggleWatchlist}
            />
          ))}
        </div>
      )}
    </div>
  );
}
