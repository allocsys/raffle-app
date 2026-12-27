// Persian completeness pass (27 Dec 2026): guards against English leaking
// into the fa UI on new features — untranslated dictionary values, raw
// notification type codes, Latin-digit grouping/dates under fa.
import { describe, expect, it } from "vitest";
import { DICTS } from "./i18n";
import { formatGrouped } from "./wallet";
import { normalizeNotificationsPage } from "./contracts";
import { limitExceededMessage } from "./limitMessage";

function leaves(obj: unknown, path = ""): Array<[string, string]> {
  if (typeof obj === "string") return [[path, obj]];
  if (typeof obj === "function") return [];
  if (obj && typeof obj === "object") {
    return Object.entries(obj).flatMap(([k, v]) =>
      leaves(v, path ? `${path}.${k}` : k),
    );
  }
  return [];
}

// Values that are intentionally Latin in fa: brand, language names, handles.
const INTENTIONAL_LATIN = new Set(["settings.english", "feed.brand"]);

describe("fa dictionary completeness", () => {
  it("has the same leaf keys as en (parity)", () => {
    const enKeys = leaves(DICTS.en).map(([k]) => k).sort();
    const faKeys = leaves(DICTS.fa).map(([k]) => k).sort();
    expect(faKeys).toEqual(enKeys);
  });

  it("no fa value is an untranslated copy of its en value", () => {
    const faMap = new Map(leaves(DICTS.fa));
    const leaks = leaves(DICTS.en)
      .filter(([k, v]) => /[A-Za-z]{3}/.test(v) && faMap.get(k) === v)
      .map(([k]) => k)
      .filter((k) => !INTENTIONAL_LATIN.has(k));
    expect(leaks).toEqual([]);
  });

  it("new-feature fa strings contain Persian script", () => {
    const faMap = new Map(leaves(DICTS.fa));
    for (const key of [
      "common.loading",
      "common.primaryNav",
      "wallet.methodStars",
      "wallet.notificationFallback",
      "wallet.notificationsTitle",
      "onboarding.skip",
      "feed.sponsoredOnly",
      "itemCard.escrowed",
    ]) {
      expect(faMap.get(key), key).toMatch(/[\u0600-\u06FF]/);
    }
  });
});

describe("fa digit formatting", () => {
  it("formatGrouped uses Persian digits + grouping under fa, Latin under en", () => {
    expect(formatGrouped(1_250_000, "fa")).toBe("۱٬۲۵۰٬۰۰۰");
    expect(formatGrouped(1_250_000, "en")).toBe("1,250,000");
  });

  it("limit reset date renders in fa-IR under fa (no Latin digits)", () => {
    const msg = limitExceededMessage(
      { kind: "deposit", resetsAt: Date.UTC(2026, 11, 28, 12) },
      DICTS.fa,
      "fa",
    );
    expect(msg).toMatch(/[\u0600-\u06FF]/);
    expect(msg).not.toMatch(/[0-9]/);
  });
});

describe("notification fallback", () => {
  it("raw type code never becomes the title", () => {
    const page = normalizeNotificationsPage({
      notifications: [{ id: 1, type: "draw_won", read: false }],
    });
    expect(page.notifications).toHaveLength(1);
    expect(page.notifications[0].title).toBe("");
    expect(page.notifications[0].type).toBe("draw_won");
  });
});
