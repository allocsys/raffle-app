// Public payment config (instructions + support/terms links) from the
// no-auth endpoint, shared by top-up sheets + profile, 30s TTL.
import { useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";
import { normalizePaymentConfig, type PaymentConfig } from "@/lib/contracts";

// Plan: payment instructions <=30s TTL (admin edits must show up promptly).
const TTL_MS = 30_000;
let cache: { config: PaymentConfig; at: number } | null = null;
let inflight: Promise<PaymentConfig | null> | null = null;

export function fetchPaymentConfig(): Promise<PaymentConfig | null> {
  if (cache && Date.now() - cache.at < TTL_MS) return Promise.resolve(cache.config);
  inflight ??= apiFetch("/api/settings/payment-config", { auth: false, cacheTtlMs: TTL_MS })
    .then(async (res) => {
      if (!res.ok) return cache?.config ?? null;
      const config = normalizePaymentConfig(await res.json().catch(() => null));
      cache = { config, at: Date.now() };
      return config;
    })
    .catch(() => cache?.config ?? null)
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/** null while loading or when the endpoint is unavailable (honest empty state). */
export function usePaymentConfig(): PaymentConfig | null {
  const [config, setConfig] = useState<PaymentConfig | null>(cache?.config ?? null);
  useEffect(() => {
    let cancelled = false;
    void fetchPaymentConfig().then((c) => {
      if (!cancelled && c) setConfig(c);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  return config;
}
