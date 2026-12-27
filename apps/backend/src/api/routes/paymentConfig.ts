import { Hono, type Context } from "hono";
import type { Env } from "@/lib/env";
import { createDbClient } from "@/lib/db/client";
import { paymentConfigFromRow, toPaymentConfigResponse } from "@/lib/gapfill";
import { sharedTtlCache } from "@/lib/ttlCache";
import {
  PAYMENT_CONFIG_CACHE_CONTROL,
  PAYMENT_CONFIG_CACHE_KEY,
  PAYMENT_CONFIG_CACHE_TTL_MS,
  jsonWithEtag,
} from "@/lib/displayCache";
import { publicConfigLimiter } from "@/lib/auth/rateLimit";
import { rateLimit } from "@/api/middleware/rateLimit";

export const paymentConfigRoute = new Hono<{ Bindings: Env }>();

// Public (no auth) manual-payment instructions + support/terms config, admin-set
// via PUT /api/admin/settings/payment-config. Defaults are empty/null: the backend
// never invents deposit addresses or support links. Mounted at /api/settings, so:
//   GET /api/settings/payment-config
// -> { paymentInstructions: {bank_transfer, crypto, crypto_usdt, crypto_bnb, irr,
//      other} (string|null each), supportUrl, supportUsername, supportTelegramUrl,
//      termsUrl }
//
// Item 14: in-process TTL 30s (payment instructions ceiling) + invalidated
// on every admin settings/payment-config write; HTTP public max-age=30,
// stale-while-revalidate=60 with ETag/If-None-Match. Item 6: per-IP rate
// limit (120/min). A missing settings row is never cached (loader throws).
async function paymentConfig(c: Context<{ Bindings: Env }>) {
  const sql = createDbClient(c.env);
  let body: ReturnType<typeof toPaymentConfigResponse>;
  try {
    body = await sharedTtlCache.getOrLoad(
      PAYMENT_CONFIG_CACHE_KEY,
      PAYMENT_CONFIG_CACHE_TTL_MS,
      async () => {
        const [row] = await sql<
          {
            payment_instructions: Record<string, string>;
            support_url: string | null;
            support_username: string | null;
            terms_url: string | null;
          }[]
        >`
          select payment_instructions, support_url, support_username, terms_url
          from platform_settings where id = true
          -- cache-bust: now()
        `;
        if (!row) throw new Error("settings_not_seeded");
        return toPaymentConfigResponse(paymentConfigFromRow(row));
      },
    );
  } catch (err) {
    if (err instanceof Error && err.message === "settings_not_seeded") {
      return c.json({ error: "settings_not_seeded" }, 500);
    }
    throw err;
  }
  return jsonWithEtag(c, body, PAYMENT_CONFIG_CACHE_CONTROL);
}

const publicConfigLimit = rateLimit({
  scope: "public-config",
  limiter: publicConfigLimiter,
  key: "ip",
});
paymentConfigRoute.get("/payment-config", publicConfigLimit, paymentConfig);
paymentConfigRoute.get("/payment-instructions", publicConfigLimit, paymentConfig);
