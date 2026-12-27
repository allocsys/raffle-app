import { Hono } from "hono";
import type { Env } from "@/lib/env";
import { createDbClient } from "@/lib/db/client";
import { paymentConfigFromRow, toPaymentConfigResponse } from "@/lib/gapfill";

export const paymentConfigRoute = new Hono<{ Bindings: Env }>();

// Public (no auth) manual-payment instructions + support/terms config, admin-set
// via PUT /api/admin/settings/payment-config. Defaults are empty/null: the backend
// never invents deposit addresses or support links. Mounted at /api/settings, so:
//   GET /api/settings/payment-config
// -> { paymentInstructions: {bank_transfer, crypto, crypto_usdt, crypto_bnb, irr,
//      other} (string|null each), supportUrl, supportUsername, supportTelegramUrl,
//      termsUrl }
async function paymentConfig(c: { env: Env; json: (body: unknown, status?: number) => Response }) {
  const sql = createDbClient(c.env);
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
  if (!row) return c.json({ error: "settings_not_seeded" }, 500);
  return c.json(toPaymentConfigResponse(paymentConfigFromRow(row)));
}

paymentConfigRoute.get("/payment-config", paymentConfig);
paymentConfigRoute.get("/payment-instructions", paymentConfig);
