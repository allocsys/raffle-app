// Tabs live in the URL hash (#reviews/kyc), so refresh keeps the screen and
// browser Back moves between tabs instead of leaving the panel. Navigation
// away from unsaved edits is held until the admin confirms.
import { useCallback, useEffect, useRef, useState } from "react";
import type { AdminTab } from "@/components/AdminNav";
import type { ReviewSection } from "@/screens/ReviewsHub";
import type { SystemSection } from "@/screens/System";
import { hasUnsaved, setUnsaved } from "@/lib/unsaved";

export interface Route {
  tab: AdminTab;
  review: ReviewSection;
  system: SystemSection;
}

const TABS: AdminTab[] = ["overview", "listings", "reviews", "users", "system"];
const REVIEWS: ReviewSection[] = ["topups", "withdrawals", "kyc", "sponsors", "campaigns"];
const SYSTEM: SystemSection[] = ["settings", "broadcast", "activity", "failed", "data", "danger", "agent-tokens"];

const pick = <T extends string>(value: string | undefined, allowed: T[], fallback: T): T =>
  allowed.includes(value as T) ? (value as T) : fallback;

export function parseRoute(hash: string, previous?: Route): Route {
  const [rawTab, section] = hash.replace(/^#/, "").split("/");
  const tab = pick(rawTab, TABS, "overview");
  return {
    tab,
    review: tab === "reviews" ? pick(section, REVIEWS, previous?.review ?? "topups") : previous?.review ?? "topups",
    system: tab === "system" ? pick(section, SYSTEM, previous?.system ?? "settings") : previous?.system ?? "settings",
  };
}

export function formatRoute(route: Route): string {
  if (route.tab === "reviews") return `#reviews/${route.review}`;
  if (route.tab === "system") return `#system/${route.system}`;
  return `#${route.tab}`;
}

export function useHashRoute() {
  const [route, setRoute] = useState(() => parseRoute(window.location.hash));
  const routeRef = useRef(route);
  /** Destination waiting for the admin to confirm discarding edits. */
  const [blocked, setBlocked] = useState<Route | null>(null);

  const apply = useCallback((next: Route) => {
    routeRef.current = next;
    setRoute(next);
  }, []);

  useEffect(() => {
    const onHashChange = () => {
      const current = routeRef.current;
      const next = parseRoute(window.location.hash, current);
      if (formatRoute(next) === formatRoute(current)) return;
      if (hasUnsaved()) {
        window.history.replaceState(null, "", formatRoute(current));
        setBlocked(next);
        return;
      }
      apply(next);
    };
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (hasUnsaved()) event.preventDefault();
    };
    window.addEventListener("hashchange", onHashChange);
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      window.removeEventListener("hashchange", onHashChange);
      window.removeEventListener("beforeunload", onBeforeUnload);
    };
  }, [apply]);

  const navigate = useCallback(
    (change: Partial<Route>) => {
      const next = { ...routeRef.current, ...change };
      if (formatRoute(next) === formatRoute(routeRef.current)) return;
      if (hasUnsaved()) {
        setBlocked(next);
        return;
      }
      window.history.pushState(null, "", formatRoute(next));
      apply(next);
    },
    [apply],
  );

  const discard = useCallback(() => {
    if (!blocked) return;
    setUnsaved(false);
    window.history.pushState(null, "", formatRoute(blocked));
    apply(blocked);
    setBlocked(null);
  }, [blocked, apply]);

  return { route, navigate, blocked, discard, stay: () => setBlocked(null) };
}
