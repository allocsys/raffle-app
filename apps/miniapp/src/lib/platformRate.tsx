// Shared USD->toman rate for the miniapp, fetched once from GET /api/settings/rate (the public,
// requireAuth-gated counterpart to the Admin Settings screen's PUT /admin/settings -- see
// apps/backend/src/api/routes/platformRate.ts). Replaces three independent hardcoded copies of
// the rate literal that used to live in App.tsx, ItemDetail.tsx, and Wallet.tsx (see plan.md
// backlog: "580_000 toman/USD rate still a duplicated literal"). Follows the same
// Provider/useX() shape as i18n.tsx's LanguageProvider/useLanguage for consistency.
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { apiFetch } from "@/lib/api";

// Used only until the real fetch resolves (or if it fails) so screens always have a number to
// render immediately rather than blocking on a loading state for a background exchange-rate
// fetch -- errors here shouldn't block ticket-buying/wallet UI, just the toman display line.
const FALLBACK_USD_TO_TOMAN_RATE = 580_000;

interface PlatformRateContextValue {
  usdToTomanRate: number;
  tonEnabled: boolean;
}

const PlatformRateContext = createContext<PlatformRateContextValue>({
  usdToTomanRate: FALLBACK_USD_TO_TOMAN_RATE,
  tonEnabled: false,
});

export function PlatformRateProvider({ children }: { children: ReactNode }) {
  const [usdToTomanRate, setUsdToTomanRate] = useState(FALLBACK_USD_TO_TOMAN_RATE);

  const [tonEnabled, setTonEnabled] = useState(false);

  useEffect(() => {
    let mounted = true;
    apiFetch("/api/settings/rate", { cacheTtlMs: 60_000 })
      .then(async (res) => {
        if (!res.ok) throw new Error(`Failed to load platform rate (${res.status})`);
        const data = (await res.json()) as { usdToTomanRate?: number; tonEnabled?: boolean };
        if (!mounted) return;
        setTonEnabled(data.tonEnabled === true);
        if (typeof data.usdToTomanRate === "number" && data.usdToTomanRate > 0) {
          setUsdToTomanRate(data.usdToTomanRate);
        }
      })
      .catch(() => {
        // Swallow -- FALLBACK_USD_TO_TOMAN_RATE stays in place. Same non-blocking, best-effort
        // pattern as other read-only miniapp fetches (see Wallet.tsx/ItemDetail.tsx error states
        // for the equivalent choice on their own primary data, made visible there instead since
        // that data can't sensibly fall back to a placeholder).
      });
    return () => {
      mounted = false;
    };
  }, []);

  const value = useMemo(
    () => ({ usdToTomanRate, tonEnabled }),
    [usdToTomanRate, tonEnabled],
  );
  return <PlatformRateContext.Provider value={value}>{children}</PlatformRateContext.Provider>;
}

export function usePlatformRate(): number {
  return useContext(PlatformRateContext).usdToTomanRate;
}

export function useTonEnabled(): boolean {
  return useContext(PlatformRateContext).tonEnabled;
}
