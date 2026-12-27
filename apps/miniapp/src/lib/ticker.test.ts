import { describe, expect, it, vi } from "vitest";
import { subscribeTicker } from "./ticker";

describe("shared ticker", () => {
  it("one interval serves many subscribers; cleanup stops it", () => {
    vi.useFakeTimers();
    try {
      const a = vi.fn();
      const b = vi.fn();
      const offA = subscribeTicker(1000, a);
      const offB = subscribeTicker(1000, b);
      expect(vi.getTimerCount()).toBe(1);
      vi.advanceTimersByTime(3000);
      expect(a).toHaveBeenCalledTimes(3);
      expect(b).toHaveBeenCalledTimes(3);
      offA();
      vi.advanceTimersByTime(1000);
      expect(a).toHaveBeenCalledTimes(3);
      expect(b).toHaveBeenCalledTimes(4);
      offB();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
