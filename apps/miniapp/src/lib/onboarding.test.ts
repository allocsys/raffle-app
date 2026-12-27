import { describe, expect, it } from "vitest";
import {
  ONBOARDING_CARD_COUNT,
  ONBOARDING_STORAGE_KEY,
  arrowAction,
  clampCardIndex,
  hasSeenOnboarding,
  markOnboardingSeen,
  nextCardIndex,
  prevCardIndex,
  shouldShowOnboarding,
  swipeAction,
} from "./onboarding";

function fakeStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
  };
}

describe("onboarding flag", () => {
  it("is unseen on first open and seen after skip/finish marks it", () => {
    const storage = fakeStorage();
    expect(hasSeenOnboarding(storage)).toBe(false);
    markOnboardingSeen(storage);
    expect(storage.map.get(ONBOARDING_STORAGE_KEY)).toBe("1");
    expect(hasSeenOnboarding(storage)).toBe(true);
  });

  it("uses a versioned key", () => {
    expect(ONBOARDING_STORAGE_KEY).toMatch(/:v\d+$/);
  });

  it("survives blocked storage without throwing", () => {
    const blocked = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    expect(hasSeenOnboarding(blocked)).toBe(false);
    expect(() => markOnboardingSeen(blocked)).not.toThrow();
    expect(hasSeenOnboarding(null)).toBe(false);
    expect(() => markOnboardingSeen(null)).not.toThrow();
  });
});

describe("shouldShowOnboarding", () => {
  it("shows once: unseen + app settled (splash done)", () => {
    expect(shouldShowOnboarding({ seen: false, appReady: true })).toBe(true);
  });
  it("waits for the splash/first load to settle", () => {
    expect(shouldShowOnboarding({ seen: false, appReady: false })).toBe(false);
  });
  it("never re-shows after seen (replay is a separate path)", () => {
    expect(shouldShowOnboarding({ seen: true, appReady: true })).toBe(false);
  });
});

describe("card navigation", () => {
  it("has 4 cards and clamps at both ends", () => {
    expect(ONBOARDING_CARD_COUNT).toBe(4);
    expect(nextCardIndex(0)).toBe(1);
    expect(nextCardIndex(3)).toBe(3);
    expect(prevCardIndex(3)).toBe(2);
    expect(prevCardIndex(0)).toBe(0);
    expect(clampCardIndex(99)).toBe(3);
    expect(clampCardIndex(-2)).toBe(0);
  });
});

describe("swipeAction", () => {
  it("LTR: drag left = next, drag right = prev", () => {
    expect(swipeAction(-80, "ltr")).toBe("next");
    expect(swipeAction(80, "ltr")).toBe("prev");
  });
  it("RTL mirrors: drag right = next, drag left = prev", () => {
    expect(swipeAction(80, "rtl")).toBe("next");
    expect(swipeAction(-80, "rtl")).toBe("prev");
  });
  it("below threshold is a tap, not a swipe", () => {
    expect(swipeAction(-47, "ltr")).toBeNull();
    expect(swipeAction(0, "rtl")).toBeNull();
    expect(swipeAction(Number.NaN, "ltr")).toBeNull();
  });
  it("exactly at threshold counts", () => {
    expect(swipeAction(-48, "ltr")).toBe("next");
  });
});

describe("arrowAction", () => {
  it("mirrors under RTL and ignores other keys", () => {
    expect(arrowAction("ArrowRight", "ltr")).toBe("next");
    expect(arrowAction("ArrowLeft", "ltr")).toBe("prev");
    expect(arrowAction("ArrowLeft", "rtl")).toBe("next");
    expect(arrowAction("ArrowRight", "rtl")).toBe("prev");
    expect(arrowAction("Enter", "ltr")).toBeNull();
  });
});
