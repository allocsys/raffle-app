import { afterEach, describe, expect, it } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { formatRoute, parseRoute, useHashRoute } from "./route";
import { setUnsaved } from "./unsaved";

afterEach(() => {
  setUnsaved(false);
  window.history.replaceState(null, "", "#");
});

describe("hash routing", () => {
  it("round-trips sections and falls back on unknown values", () => {
    expect(formatRoute(parseRoute("#reviews/kyc"))).toBe("#reviews/kyc");
    expect(formatRoute(parseRoute("#system/nope"))).toBe("#system/settings");
    expect(formatRoute(parseRoute("#bogus"))).toBe("#overview");
  });

  it("starts from the URL and writes it on navigation", () => {
    window.history.replaceState(null, "", "#users");
    const { result } = renderHook(() => useHashRoute());
    expect(result.current.route.tab).toBe("users");
    act(() => result.current.navigate({ tab: "listings" }));
    expect(window.location.hash).toBe("#listings");
  });

  it("holds navigation while there are unsaved edits, until discarded", () => {
    window.history.replaceState(null, "", "#system/settings");
    const { result } = renderHook(() => useHashRoute());
    setUnsaved(true);
    act(() => result.current.navigate({ tab: "users" }));
    expect(result.current.route.tab).toBe("system");
    expect(result.current.blocked?.tab).toBe("users");
    act(() => result.current.discard());
    expect(window.location.hash).toBe("#users");
    expect(result.current.route.tab).toBe("users");
  });
});
