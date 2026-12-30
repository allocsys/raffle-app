// My tickets (27 Dec 2026 upgrades). Designed against the proposed contract
// GET /api/me/tickets (see normalizeMyTickets in lib/contracts.ts). Until the
// backend ships it, a 404/501 shows an honest "not available yet" state
// instead of inventing ticket data.
import { useEffect, useState } from "react";
import { IconTicket } from "@tabler/icons-react";
import { ItemImage } from "@/components/ItemCard";
import { EmptyState, ErrorState } from "@/components/ui";
import { useLanguage, Num, Countdown } from "@/lib/i18n";
import { apiFetch } from "@/lib/api";
import { normalizeMyTickets, type MyTicketEntry } from "@/lib/contracts";
import { haptic } from "@/lib/telegram";

interface MyTicketsProps {
  onSelectItem?: (id: string) => void;
  onNavigateToFeed?: () => void;
  /** E3: replay the draw reveal for a settled item. */
  onViewDraw?: (itemId: string) => void;
}

type LoadState = "loading" | "ready" | "error" | "unavailable";

// Module-level cache: the tab unmounts on switch, so without this every open
// replayed skeleton -> cards and the layout jumped. Cached entries render
// instantly in place; the fetch refreshes silently behind them.
let cachedEntries: MyTicketEntry[] | null = null;
let cachedCursor: string | null = null;

const readCursor = (body: unknown): string | null => {
  const next = (body as { nextCursor?: unknown } | null)?.nextCursor;
  return typeof next === "string" && next ? next : null;
};

export function MyTickets({ onSelectItem, onNavigateToFeed, onViewDraw }: MyTicketsProps) {
  const { strings } = useLanguage();
  const [state, setState] = useState<LoadState>(cachedEntries ? "ready" : "loading");
  const [entries, setEntries] = useState<MyTicketEntry[]>(cachedEntries ?? []);
  const [reloadKey, setReloadKey] = useState(0);
  const [cursor, setCursor] = useState<string | null>(cachedCursor);
  const [loadingMore, setLoadingMore] = useState(false);

  const loadMore = async () => {
    if (!cursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const res = await apiFetch(`/api/me/tickets?cursor=${encodeURIComponent(cursor)}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body: unknown = await res.json();
      const more = normalizeMyTickets(body);
      setEntries((prev) => {
        const seen = new Set(prev.map((e) => e.itemId));
        return [...prev, ...more.filter((e) => !seen.has(e.itemId))];
      });
      setCursor(readCursor(body));
    } catch {
      // The button stays, so the person can try again.
    } finally {
      setLoadingMore(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    if (!cachedEntries) setState("loading");
    apiFetch("/api/me/tickets")
      .then(async (res) => {
        if (cancelled) return;
        if (res.status === 404 || res.status === 501) {
          setState("unavailable");
          return;
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body: unknown = await res.json().catch(() => null);
        const next = normalizeMyTickets(body);
        cachedEntries = next;
        cachedCursor = readCursor(body);
        setCursor(cachedCursor);
        setEntries(next);
        setState("ready");
      })
      .catch(() => {
        if (!cancelled) setState("error");
      });
    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  const statusLabel = (status: string): { text: string; color: string } => {
    switch (status) {
      case "won":
        return { text: strings.myTickets.statusWon, color: "var(--teal)" };
      case "lost":
        return { text: strings.myTickets.statusLost, color: "var(--text-3)" };
      case "completed":
      case "rerolled":
        // Settled, but the server sent no outcome: never claim a win.
        return { text: strings.myTickets.statusDrawn, color: "var(--text-3)" };
      case "refunded":
        return { text: strings.myTickets.statusRefunded, color: "var(--coral)" };
      case "pending":
      case "drawing":
        return { text: strings.myTickets.statusPending, color: "var(--gold)" };
      default:
        return { text: strings.myTickets.statusOpen, color: "var(--gold)" };
    }
  };

  return (
    <div className="screen-enter" style={{ display: "flex", flexDirection: "column", gap: 16, paddingTop: 16 }}>
      <div>
        <h1 style={{ fontFamily: "var(--font-heading)", fontSize: 24, fontWeight: 800, color: "var(--text-1)", margin: 0 }}>
          {strings.myTickets.title}
          <span style={{ color: "var(--gold)" }}>.</span>
        </h1>
        <p style={{ fontSize: 13, color: "var(--text-2)", margin: "4px 0 0" }}>{strings.myTickets.subtitle}</p>
      </div>

      {state === "loading" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }} role="status" aria-label={strings.common.loading}>
          {[0, 1].map((i) => (
            <div key={i} className="stub" aria-hidden="true" style={{ cursor: "default", minHeight: 148 }}>
              <div className="skeleton" style={{ width: 104, borderRadius: 0 }} />
              <div className="stub-perf" />
              <div className="stub-info" style={{ gap: 10 }}>
                <div className="skeleton" style={{ height: 16, width: "70%" }} />
                <div className="skeleton" style={{ height: 14, width: "45%" }} />
                <div style={{ display: "flex", gap: 6 }}>
                  <div className="skeleton" style={{ height: 24, width: 44, borderRadius: 8 }} />
                  <div className="skeleton" style={{ height: 24, width: 44, borderRadius: 8 }} />
                  <div className="skeleton" style={{ height: 24, width: 44, borderRadius: 8 }} />
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
      {state === "error" && (
        <ErrorState message={strings.myTickets.loadError} onRetry={() => setReloadKey((k) => k + 1)} />
      )}
      {state === "unavailable" && (
        <EmptyState
          icon={<IconTicket size={32} stroke={1.5} />}
          headline={strings.myTickets.emptyHeadline}
          body={strings.myTickets.unavailable}
          actionLabel={strings.myTickets.browseFeed}
          onAction={onNavigateToFeed}
        />
      )}
      {state === "ready" && entries.length === 0 && (
        <EmptyState
          icon={<IconTicket size={32} stroke={1.5} />}
          headline={strings.myTickets.emptyHeadline}
          body={strings.myTickets.emptyBody}
          actionLabel={strings.myTickets.browseFeed}
          onAction={onNavigateToFeed}
        />
      )}
      {state === "ready" &&
        entries.map((entry) => {
          const status = statusLabel(entry.status);
          const msRemaining = entry.endsAt != null ? Math.max(0, entry.endsAt - Date.now()) : null;
          return (
            <div
              key={entry.itemId}
              role="button"
              tabIndex={0}
              aria-label={entry.itemTitle}
              onClick={() => {
                haptic("tap");
                onSelectItem?.(entry.itemId);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onSelectItem?.(entry.itemId);
                }
              }}
              className="stub"
            >
              <div className="stub-photo">
                <ItemImage imageUrl={entry.imageUrl} title={entry.itemTitle} />
              </div>
              <div className="stub-perf" />
              <div className="stub-info" style={{ gap: 8 }}>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "flex-start" }}>
                  <span style={{ fontFamily: "var(--font-heading)", fontSize: 15, fontWeight: 600, color: "var(--text-1)", lineHeight: 1.25 }}>
                    {entry.itemTitle}
                  </span>
                  <span
                    style={{
                      fontSize: 11,
                      fontWeight: 700,
                      color: status.color,
                      border: "1px solid var(--hairline)",
                      borderRadius: 100,
                      padding: "2px 8px",
                      flexShrink: 0,
                    }}
                  >
                    {status.text}
                  </span>
                </div>
                <div style={{ fontSize: 12, color: "var(--text-2)" }}>
                  <Num>{entry.quantity}</Num>{" "}
                  {entry.quantity === 1 ? strings.itemDetail.ticketWord : strings.itemDetail.ticketsWord}
                  {msRemaining != null && msRemaining > 0 && (
                    <>
                      {" · "}
                      {strings.myTickets.drawIn}{" "}
                      <Countdown msRemaining={msRemaining} common={strings.common} style="words" />
                    </>
                  )}
                </div>
                {onViewDraw && ["won", "lost", "completed", "rerolled", "drawn", "settled"].includes(entry.status) && (
                  <button
                    onClick={(e) => { e.stopPropagation(); haptic("tap"); onViewDraw(entry.itemId); }}
                    style={{ alignSelf: "flex-start", background: "none", border: "1px solid var(--hairline)", borderRadius: 100, padding: "6px 14px", minHeight: 36, fontSize: 12, fontWeight: 700, color: "var(--gold)", cursor: "pointer" }}
                  >
                    {strings.draw.replayReveal}
                  </button>
                )}
                {entry.ticketNumbers.length > 0 && (
                  <div>
                    <div style={{ fontSize: 11, color: "var(--text-3)", marginBottom: 4 }}>
                      {strings.myTickets.ticketNumbers}
                    </div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                      {entry.ticketNumbers.map((n) => (
                        <span
                          key={n}
                          style={{
                            fontFamily: "var(--font-heading)",
                            fontSize: 12,
                            fontWeight: 700,
                            color: "#3D2C05",
                            background: "var(--gradient-gold)",
                            borderRadius: 8,
                            padding: "3px 9px",
                          }}
                        >
                          <Num>#{n}</Num>
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      {state === "ready" && cursor && (
        <button className="chip" onClick={() => void loadMore()} disabled={loadingMore} style={{ alignSelf: "center" }}>
          {strings.myTickets.loadMore}
        </button>
      )}
    </div>
  );
}
