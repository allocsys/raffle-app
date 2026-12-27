// Onboarding tutorial (Joe, 27 Dec 2026): shown once on first open, after the
// intro splash settles; replayable from Profile. Pure logic lives here so the
// flag/navigation/swipe rules are unit-testable without rendering.

export const ONBOARDING_CARD_COUNT = 4;
/** Versioned so a future tutorial revision can re-show by bumping to :v2. */
export const ONBOARDING_STORAGE_KEY = "raffle-onboarding:v1";
/** Horizontal drag distance (px) that counts as a swipe rather than a tap. */
export const SWIPE_THRESHOLD_PX = 48;

type StorageLike = Pick<Storage, "getItem" | "setItem">;

function defaultStorage(): StorageLike | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null; // storage blocked (private mode / sandbox) -- treat as unseen
  }
}

export function hasSeenOnboarding(storage: StorageLike | null = defaultStorage()): boolean {
  try {
    return storage?.getItem(ONBOARDING_STORAGE_KEY) != null;
  } catch {
    return false;
  }
}

export function markOnboardingSeen(storage: StorageLike | null = defaultStorage()): void {
  try {
    storage?.setItem(ONBOARDING_STORAGE_KEY, "1");
  } catch {
    // Non-fatal: worst case the tutorial shows again next launch.
  }
}

/**
 * First-run gate: only once the app has settled (first load done, intro splash
 * dismissed) and only if never seen/skipped. Replay bypasses this entirely --
 * it never reads or clears the flag.
 */
export function shouldShowOnboarding(opts: { seen: boolean; appReady: boolean }): boolean {
  return opts.appReady && !opts.seen;
}

export function clampCardIndex(index: number, count: number = ONBOARDING_CARD_COUNT): number {
  return Math.min(Math.max(index, 0), count - 1);
}

export function nextCardIndex(index: number, count: number = ONBOARDING_CARD_COUNT): number {
  return clampCardIndex(index + 1, count);
}

export function prevCardIndex(index: number, count: number = ONBOARDING_CARD_COUNT): number {
  return clampCardIndex(index - 1, count);
}

export type SwipeAction = "next" | "prev" | null;

/**
 * Map a horizontal drag to a card move. LTR: drag left = next, drag right =
 * prev. RTL mirrors it (the next card sits to the left), matching how the
 * track is laid out under dir="rtl".
 */
export function swipeAction(
  deltaX: number,
  dir: "ltr" | "rtl",
  threshold: number = SWIPE_THRESHOLD_PX,
): SwipeAction {
  if (!Number.isFinite(deltaX) || Math.abs(deltaX) < threshold) return null;
  const draggedLeft = deltaX < 0;
  if (dir === "rtl") return draggedLeft ? "prev" : "next";
  return draggedLeft ? "next" : "prev";
}

/**
 * Arrow-key navigation: the arrow pointing toward the next card advances
 * (Right in LTR, Left in RTL) -- opposite sign to a drag, which pulls the
 * current card away in the other direction.
 */
export function arrowAction(key: string, dir: "ltr" | "rtl"): SwipeAction {
  if (key !== "ArrowLeft" && key !== "ArrowRight") return null;
  const towardNext = dir === "rtl" ? key === "ArrowLeft" : key === "ArrowRight";
  return towardNext ? "next" : "prev";
}
