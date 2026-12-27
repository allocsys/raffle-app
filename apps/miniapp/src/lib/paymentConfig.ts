// Public payment config (instructions + support/terms links), fetched once
// per launch from the no-auth endpoint and shared by top-up sheets + profile.
import { useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";
import { normalizePaymentConfig, type PaymentConfig } from "@/lib/contracts";

let cache: PaymentConfig | null = null;
let inflight: Promise<PaymentConfig | null> | null = null;

export function fetchPaymentConfig(): Promise<PaymentConfig | null> {
  if (cache) return Promise.resolve(cache);
  inflight ??= apiFetch("/api/settings/payment-config", { auth: false })
    .then(async (res) => {
      if (!res.ok) return null;
      cache = normalizePaymentConfig(await res.json().catch(() => null));
      return cache;
    })
    .catch(() => null)
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/** null while loading or when the endpoint is unavailable (honest empty state). */
export function usePaymentConfig(): PaymentConfig | null {
  const [config, setConfig] = useState<PaymentConfig | null>(cache);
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
