// Shared ticker (best-practices item 28): one interval per cadence for the
// whole app instead of a timer per card. Pauses while the document is hidden
// and ticks immediately on return so countdowns never show stale values.
import { useEffect, useState } from "react";

type Listener = (now: number) => void;

interface Ticker {
  listeners: Set<Listener>;
  timer: ReturnType<typeof setInterval> | null;
  onVisibility: () => void;
}

const tickers = new Map<number, Ticker>();

function start(ticker: Ticker, intervalMs: number) {
  if (ticker.timer != null || document.visibilityState !== "visible") return;
  ticker.timer = setInterval(() => {
    const now = Date.now();
    for (const listener of ticker.listeners) listener(now);
  }, intervalMs);
}

function stop(ticker: Ticker) {
  if (ticker.timer != null) clearInterval(ticker.timer);
  ticker.timer = null;
}

export function subscribeTicker(intervalMs: number, listener: Listener): () => void {
  let ticker = tickers.get(intervalMs);
  if (!ticker) {
    ticker = {
      listeners: new Set(),
      timer: null,
      onVisibility: () => {
        const t = tickers.get(intervalMs);
        if (!t) return;
        if (document.visibilityState === "visible") {
          const now = Date.now();
          for (const l of t.listeners) l(now);
          start(t, intervalMs);
        } else {
          stop(t);
        }
      },
    };
    tickers.set(intervalMs, ticker);
    document.addEventListener("visibilitychange", ticker.onVisibility);
  }
  ticker.listeners.add(listener);
  start(ticker, intervalMs);
  return () => {
    ticker.listeners.delete(listener);
    if (ticker.listeners.size === 0) {
      stop(ticker);
      document.removeEventListener("visibilitychange", ticker.onVisibility);
      tickers.delete(intervalMs);
    }
  };
}

/** Current time, re-rendering on the shared cadence (default 1s). */
export function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => subscribeTicker(intervalMs, setNow), [intervalMs]);
  return now;
}
