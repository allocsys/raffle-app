import { useCallback, useMemo, useRef, useState, useEffect } from "react";
import { createPortal } from "react-dom";
import {
  IconAdjustmentsHorizontal,
  IconArrowsSort,
  IconCash,
  IconCheck,
  IconDeviceGamepad2,
  IconDeviceMobile,
  IconRefresh,
  IconSearch,
  IconTrophy,
  type Icon,
} from "@tabler/icons-react";
import { ItemCard, ItemImage, SponsorAvatar, type Item } from "@/components/ItemCard";
import { BottomSheet, EmptyState, ErrorState, ProgressBar, ProgressRing, SectionHeader, SkeletonList } from "@/components/ui";
import { useLanguage, Num, OddsText, Countdown } from "@/lib/i18n";
import { formatGrouped } from "@/lib/wallet";
import { apiFetch } from "@/lib/api";
import { normalizeWinners } from "@/lib/contracts";
import {
  feedCategories,
  filterFeedItems,
  isAlmostFull,
  progressPct,
  sortFeedItems,
  ticketsLeft,
  type FeedSort,
  type FeedSourceFilter,
} from "@/lib/feed";
import { haptic } from "@/lib/telegram";
import { maskWinnerName } from "@/lib/drawReveal";
export { maskWinnerName };
import { useNow } from "@/lib/ticker";

interface FeedProps {
  items: Item[];
  loading: boolean;
  error: boolean;
  onToggleWatchlist: (id: string) => void;
  onSelectItem?: (id: string) => void;
  /** E3: replay a winner's draw reveal from the winners wall. */
  onViewDraw?: (itemId: string) => void;
  onRefresh?: () => void;
}

interface Winner {
  id: string;
  itemId?: string;
  name: string;
  itemWon: string;
}

function WinnerWall({ onViewDraw }: { onViewDraw?: (itemId: string) => void }) {
  const { strings } = useLanguage();
  const [winners, setWinners] = useState<Winner[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    apiFetch("/api/winners", { cacheTtlMs: 15_000 })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = normalizeWinners(await res.json().catch(() => null));
        if (!cancelled) {
          setWinners(data.map((w) => ({ ...w, name: maskWinnerName(w.name) })).filter((w) => w.name));
          setLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (loading) {
    return (
      <div style={{ display: "flex", gap: 10 }} aria-hidden="true">
        {[0, 1, 2].map((i) => (
          <div key={i} className="skeleton" style={{ width: 132, height: 92, flexShrink: 0 }} />
        ))}
      </div>
    );
  }
  if (winners.length === 0) return null;

  return (
    <div className="no-scrollbar" style={{ display: "flex", gap: 10, overflowX: "auto", paddingBottom: 4 }}>
      {winners.map((winner) => (
        <div
          key={winner.id}
          className="screen-enter"
          role={winner.itemId && onViewDraw ? "button" : undefined}
          tabIndex={winner.itemId && onViewDraw ? 0 : undefined}
          aria-label={winner.itemId && onViewDraw ? strings.draw.replayReveal : undefined}
          onClick={() => { if (winner.itemId && onViewDraw) { haptic("tap"); onViewDraw(winner.itemId); } }}
          onKeyDown={(e) => { if ((e.key === "Enter" || e.key === " ") && winner.itemId && onViewDraw) { e.preventDefault(); onViewDraw(winner.itemId); } }}
          style={{
            cursor: winner.itemId && onViewDraw ? "pointer" : undefined,
            flexShrink: 0,
            width: 148,
            background: "var(--gradient-hero)",
            border: "1px solid var(--hairline)",
            borderRadius: 16,
            padding: 12,
            boxShadow: "var(--shadow-card)",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
            <span
              aria-hidden="true"
              style={{
                width: 32,
                height: 32,
                borderRadius: "50%",
                background: "var(--gradient-gold)",
                color: "#3D2C05",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                fontFamily: "var(--font-heading)",
                fontWeight: 700,
                fontSize: 14,
              }}
            >
              {winner.name.charAt(0).toUpperCase()}
            </span>
            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                background: "rgba(47,191,143,0.14)",
                color: "var(--teal)",
                fontSize: 10,
                fontWeight: 700,
                padding: "3px 8px",
                borderRadius: 100,
              }}
            >
              <IconTrophy size={11} /> {strings.feed.wonBadge}
            </span>
          </div>
          <div style={{ fontSize: 13, fontWeight: 600, color: "var(--text-1)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {winner.name}
          </div>
          <div style={{ fontSize: 12, color: "var(--text-2)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {winner.itemWon}
          </div>
        </div>
      ))}
    </div>
  );
}

function pickFeatured(items: Item[]): Item | undefined {
  return items.reduce<Item | undefined>((soonest, item) => {
    if (item.endsAt == null) return soonest;
    if (!soonest || (soonest.endsAt != null && item.endsAt < soonest.endsAt)) return item;
    return soonest;
  }, undefined);
}

function HeroCard({ item, onSelect }: { item: Item; onSelect?: (id: string) => void }) {
  const { strings, language } = useLanguage();
  const now = useNow(1000); // shared ticker (item 28)
  const msRemaining = Math.max(0, (item.endsAt ?? now) - now);

  const pct = progressPct(item);
  const left = ticketsLeft(item);

  return (
    <div
      className="screen-enter"
      style={{
        background: "var(--gradient-hero)",
        border: "1px solid var(--hairline)",
        borderRadius: "var(--radius-card)",
        overflow: "hidden",
        boxShadow: "var(--shadow-card)",
      }}
    >
      <div style={{ position: "relative", height: 200 }}>
        <ItemImage imageUrl={item.imageUrl} title={item.title} iconSize={40} />
        <div
          style={{
            position: "absolute",
            insetInlineStart: 14,
            bottom: 14,
            background: "var(--coral)",
            color: "#3D1206",
            fontFamily: "var(--font-heading)",
            fontSize: 11,
            fontWeight: 700,
            padding: "4px 10px",
            borderRadius: 100,
          }}
        >
          {strings.feed.heroEndingSoon}
        </div>
        {item.sponsor && (
          <div
            style={{
              position: "absolute",
              insetInlineStart: 14,
              top: 14,
              display: "flex",
              alignItems: "center",
              gap: 6,
              background: "rgba(18,16,28,0.82)",
              color: "#F4F2FA",
              fontSize: 11,
              fontWeight: 700,
              paddingBlock: 4,
              paddingInlineStart: 5,
              paddingInlineEnd: 10,
              borderRadius: 100,
              maxWidth: "75%",
            }}
          >
            <SponsorAvatar sponsor={item.sponsor} size={20} />
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {item.sponsor.channelTitle ?? (item.sponsor.username ? `@${item.sponsor.username}` : "")}
            </span>
            <span style={{ color: "var(--gold-2)" }}>{strings.itemCard.sponsored}</span>
          </div>
        )}
        {isAlmostFull(item) && (
          <div
            style={{
              position: "absolute",
              insetInlineEnd: 14,
              bottom: 14,
              background: "rgba(18,16,28,0.82)",
              color: "var(--gold-2)",
              fontSize: 11,
              fontWeight: 700,
              padding: "4px 10px",
              borderRadius: 100,
            }}
          >
            <Num>{left}</Num> {strings.itemCard.ticketsLeftWord}
          </div>
        )}
      </div>

      <div style={{ padding: "16px 18px 18px", display: "flex", flexDirection: "column", gap: 12 }}>
        <div style={{ display: "flex", gap: 14, alignItems: "center" }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontFamily: "var(--font-heading)", fontSize: 19, fontWeight: 700, color: "var(--text-1)", lineHeight: 1.25 }}>
              {item.title}
            </div>
            <div style={{ fontSize: 12, color: "var(--text-2)", marginTop: 4 }}>
              <OddsText n={item.oddsDenominator} /> {strings.feed.heroOddsWord} ·{" "}
              <Num>{`${item.ticketsSold} / ${item.ticketsTotal}`}</Num> {strings.feed.heroTicketsWord}
            </div>
          </div>
          <ProgressRing pct={pct} label={`${pct}%`} />
        </div>

        <ProgressBar pct={pct} hot={isAlmostFull(item)} label={strings.feed.salesProgress} />

        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end" }}>
          <div>
            <div style={{ fontSize: 11, color: "var(--text-3)", marginBottom: 2 }}>{strings.feed.heroTicketPrice}</div>
            <div style={{ fontFamily: "var(--font-heading)", fontSize: 21, fontWeight: 700, color: "var(--gold)", fontVariantNumeric: "tabular-nums" }}>
              <Num>${item.priceUsd.toFixed(2)}</Num>
            </div>
            <div style={{ fontSize: 12, color: "var(--text-2)", marginTop: 2 }}>
              (<Num>{formatGrouped(item.priceToman, language)}</Num> {strings.itemCard.toman})
            </div>
          </div>
          <div style={{ textAlign: "end" }}>
            <div style={{ fontSize: 11, color: "var(--text-3)", marginBottom: 2 }}>{strings.feed.heroDrawIn}</div>
            <div style={{ fontFamily: "var(--font-heading)", fontSize: 21, fontWeight: 700, color: "var(--coral)", fontVariantNumeric: "tabular-nums" }}>
              <Countdown msRemaining={msRemaining} common={strings.common} style="clock" />
            </div>
          </div>
        </div>

        <button
          className="btn-gold"
          onClick={() => {
            haptic("tap");
            onSelect?.(item.id);
          }}
          style={{ width: "100%", padding: 14, fontSize: 15 }}
        >
          {strings.feed.heroBuyButton}
        </button>
      </div>
    </div>
  );
}

export function isPurchasable(item: Item, now: number = Date.now()): boolean {
  if (item.isPaused) return false;
  if (item.status && item.status !== "open") return false;
  if (item.endsAt != null && item.endsAt <= now) return false;
  if (item.ticketsSold >= item.ticketsTotal) return false;
  return true;
}

const SORTS: FeedSort[] = ["ending", "popular", "odds", "priceAsc", "priceDesc"];
const SOURCES: FeedSourceFilter[] = ["all", "sponsored"];
const CATEGORY_ICONS: Record<string, Icon> = {
  cash: IconCash,
  electronics: IconDeviceMobile,
  gaming: IconDeviceGamepad2,
};

export function Feed({ items, loading, error, onToggleWatchlist, onSelectItem, onViewDraw, onRefresh }: FeedProps) {
  const { strings } = useLanguage();
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<FeedSort>("ending");
  const [category, setCategory] = useState<string | null>(null);
  const [source, setSource] = useState<FeedSourceFilter>("all");
  const [sheetOpen, setSheetOpen] = useState(false);
  // Stable: the sheet re-runs its focus handling whenever onClose changes.
  const closeSheet = useCallback(() => setSheetOpen(false), []);
  const [pullY, setPullY] = useState(0);
  const touchStartY = useRef<number | null>(null);

  // Expired / closed / paused / sold-out items must not sit in the feed looking
  // purchasable until a backend cron flips them (audit P2).
  const liveItems = useMemo(() => items.filter((item) => isPurchasable(item)), [items]);
  const categories = useMemo(() => feedCategories(liveItems), [liveItems]);
  const visible = useMemo(
    () => sortFeedItems(filterFeedItems(liveItems, query, category, source), sort),
    [liveItems, query, category, source, sort],
  );
  const filtering = query.trim() !== "" || category !== null || source !== "all";
  const clearFilters = () => {
    setQuery("");
    setCategory(null);
    setSource("all");
  };
  const featured = filtering ? undefined : pickFeatured(visible);
  const restItems = featured ? visible.filter((item) => item.id !== featured.id) : visible;

  const sortLabel: Record<FeedSort, string> = {
    ending: strings.feed.sortEnding,
    popular: strings.feed.sortPopular,
    odds: strings.feed.sortOdds,
    priceAsc: strings.feed.sortPriceAsc,
    priceDesc: strings.feed.sortPriceDesc,
  };

  return (
    <div
      className="screen-enter"
      style={{ display: "flex", flexDirection: "column", gap: 12, paddingTop: 12 }}
      onTouchStart={(e) => {
        touchStartY.current = window.scrollY <= 0 ? e.touches[0].clientY : null;
      }}
      onTouchMove={(e) => {
        if (touchStartY.current == null) return;
        setPullY(Math.min(72, Math.max(0, e.touches[0].clientY - touchStartY.current)));
      }}
      onTouchEnd={() => {
        if (pullY > 56 && onRefresh) {
          haptic("tap");
          onRefresh();
        }
        touchStartY.current = null;
        setPullY(0);
      }}
    >
      {pullY > 8 && (
        <div style={{ display: "flex", justifyContent: "center", color: "var(--gold)", transform: `rotate(${pullY * 3}deg)` }}>
          <IconRefresh size={20} />
        </div>
      )}

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <img src="/logo.png" alt="" width={38} height={38} style={{ borderRadius: 11 }} />
          <div>
            <h1 style={{ fontFamily: "var(--font-heading)", fontSize: 21, fontWeight: 800, color: "var(--text-1)", margin: 0, lineHeight: 1.15 }}>
              {strings.feed.brand}
              <span style={{ color: "var(--gold)" }}>.</span>
            </h1>
            <div style={{ fontSize: 12, color: "var(--text-2)" }}>{strings.feed.tagline}</div>
          </div>
        </div>
        {onRefresh && (
          <button
            className="btn-ghost"
            aria-label={strings.feed.refresh}
            onClick={() => {
              haptic("tap");
              onRefresh();
            }}
            style={{ minHeight: 38, minWidth: 38, padding: 8, borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center" }}
          >
            <IconRefresh size={18} />
          </button>
        )}
      </div>

      <div style={{ display: "flex", gap: 8 }}>
        <label style={{ position: "relative", display: "block", flex: 1, minWidth: 0 }}>
          <IconSearch
            size={18}
            style={{ position: "absolute", insetInlineStart: 16, top: "50%", transform: "translateY(-50%)", color: "var(--text-3)" }}
          />
          <input
            className="search-input"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={strings.feed.searchPlaceholder}
            aria-label={strings.feed.searchPlaceholder}
            style={{ paddingInlineStart: 44, minHeight: 46 }}
          />
        </label>
        <button
          type="button"
          className="btn-ghost"
          aria-label={strings.feed.filters}
          aria-haspopup="dialog"
          onClick={() => {
            haptic("tap");
            setSheetOpen(true);
          }}
          style={{ position: "relative", width: 46, minHeight: 46, padding: 0, flexShrink: 0, borderRadius: 14, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--gold-2)" }}
        >
          <IconAdjustmentsHorizontal size={20} />
          {(sort !== "ending" || source !== "all") && (
            <span aria-hidden="true" style={{ position: "absolute", top: 8, insetInlineEnd: 8, width: 7, height: 7, borderRadius: "50%", background: "var(--gold)" }} />
          )}
        </button>
      </div>

      {categories.length > 0 && (
        <div className="no-scrollbar" style={{ display: "flex", gap: 8, overflowX: "auto", paddingBottom: 2 }} role="group" aria-label={strings.feed.categoryGroup}>
          <button
            type="button"
            className="chip"
            data-active={category === null}
            aria-pressed={category === null}
            onClick={() => setCategory(null)}
          >
            {strings.feed.allCategories}
          </button>
          {categories.map((cat) => {
            const key = cat.toLowerCase();
            const CategoryIcon = CATEGORY_ICONS[key];
            return (
              <button
                type="button"
                key={cat}
                className="chip"
                data-active={category === cat}
                aria-pressed={category === cat}
                onClick={() => {
                  haptic("select");
                  setCategory(category === cat ? null : cat);
                }}
                style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
              >
                {CategoryIcon && <CategoryIcon size={16} aria-hidden="true" />}
                {strings.feed.categoryNames[key] ?? cat}
              </button>
            );
          })}
        </div>
      )}

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 12, color: "var(--text-3)" }}>
        <span>
          <Num>{visible.length}</Num> {strings.feed.resultsWord}
        </span>
        <button
          type="button"
          onClick={() => setSheetOpen(true)}
          style={{ display: "inline-flex", alignItems: "center", gap: 4, background: "none", border: 0, padding: "6px 0", color: "var(--gold-2)", fontSize: 12, cursor: "pointer" }}
        >
          <IconArrowsSort size={14} aria-hidden="true" />
          {source === "sponsored" ? `${strings.feed.sponsoredOnly} · ` : ""}
          {sortLabel[sort]}
        </button>
      </div>

      {/* Portalled: the screen's entry transform would trap a fixed overlay under the tab bar. */}
      {sheetOpen && createPortal(
        <BottomSheet title={strings.feed.filters} closeLabel={strings.feed.closeFilters} onClose={closeSheet}>
          <div role="group" aria-label={strings.feed.sortGroup} style={{ display: "flex", flexDirection: "column" }}>
            {SORTS.map((key) => (
              <button
                type="button"
                key={key}
                aria-pressed={sort === key}
                onClick={() => {
                  haptic("select");
                  setSort(key);
                }}
                style={{ display: "flex", justifyContent: "space-between", alignItems: "center", minHeight: 46, padding: 0, background: "none", border: 0, borderBottom: "1px solid var(--hairline)", color: sort === key ? "var(--gold-2)" : "var(--text-1)", fontSize: 14, fontWeight: sort === key ? 700 : 400, cursor: "pointer" }}
              >
                {sortLabel[key]}
                {sort === key && <IconCheck size={18} aria-hidden="true" />}
              </button>
            ))}
          </div>
          <div role="group" aria-label={strings.feed.sourceGroup} style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
            {SOURCES.map((key) => (
              <button
                type="button"
                key={key}
                className="chip"
                data-active={source === key}
                aria-pressed={source === key}
                onClick={() => {
                  haptic("select");
                  setSource(key);
                }}
                style={{ minHeight: 44 }}
              >
                {key === "all" ? strings.feed.allCategories : strings.feed.sponsoredOnly}
              </button>
            ))}
          </div>
          <button type="button" className="btn-gold" onClick={closeSheet}>
            {strings.feed.showResults}
          </button>
        </BottomSheet>,
        document.body,
      )}

      {loading && <SkeletonList count={3} />}

      {!loading && error && <ErrorState message={strings.feed.loadError} onRetry={onRefresh} />}

      {!loading && !error && liveItems.length === 0 && (
        <EmptyState headline={strings.feed.empty} actionLabel={onRefresh ? strings.feed.refresh : undefined} onAction={onRefresh} />
      )}

      {!loading && !error && liveItems.length > 0 && visible.length === 0 && (
        <EmptyState
          headline={source === "sponsored" ? strings.feed.noSponsored : strings.feed.noResults}
          body={source === "sponsored" ? strings.feed.noSponsoredBody : undefined}
          actionLabel={strings.feed.clearFilters}
          onAction={clearFilters}
        />
      )}

      {!loading && !error && visible.length > 0 && (
        <>
          {featured && <div className="fold-in"><HeroCard item={featured} onSelect={onSelectItem} /></div>}
          <SectionHeader>{strings.feed.liveNow}</SectionHeader>
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            {restItems.map((item, i) => (
              <div key={item.id} className="fold-in" style={{ animationDelay: `${Math.min(i, 6) * 70}ms` }}>
                <ItemCard item={item} onSelect={onSelectItem} onToggleWatchlist={onToggleWatchlist} />
              </div>
            ))}
          </div>
        </>
      )}

      <SectionHeader>{strings.feed.winnerWall}</SectionHeader>
      <WinnerWall onViewDraw={onViewDraw} />
    </div>
  );
}
