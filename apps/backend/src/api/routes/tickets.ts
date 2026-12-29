import { Hono } from "hono";
import type { AppEnv } from "@/lib/appEnv";
import { db } from "@/lib/db/client";
import type { ItemRow } from "@/lib/db/types";
import { itemColumns } from "@/lib/db/columns";
import { requireAuth } from "@/api/middleware/auth";
import { isUuid, isValidIdempotencyKey } from "@/lib/http";
import { parseSchemaBody } from "@/lib/schema";
import {
  bundleDiscountBps,
  bundlePriceUsd,
  referralSettingsFromRow,
  referralTierBonusUsd,
  referralTierFor,
  roundUsd,
} from "@/lib/economics";
import { dispatchOutboxSoon, enqueueOutbox } from "@/lib/outbox";
import { checkTicketSpendLimit } from "@/lib/limits";
import { RouteError, routeErrorResponse } from "@/lib/errors";
import { ticketBuyLimiter } from "@/lib/auth/rateLimit";
import { rateLimit } from "@/api/middleware/rateLimit";

export const ticketsRoute = new Hono<AppEnv>();

const MAX_QUANTITY_PER_PURCHASE = 1000;

/**
 * POST /api/items/:itemId/tickets { quantity, idempotencyKey }
 * (Idempotency-Key header also accepted; one of the two is REQUIRED.)
 *
 * Concurrency (audit P0-4): locks the USER row first, then the item row — a consistent
 * lock order everywhere money moves — so concurrent purchases on different items can't
 * both spend the same balance, and the item lock still prevents overselling.
 * Replay with the same idempotency key returns the original ticket numbers with
 * `idempotentReplay: true` instead of buying twice. Sold-out draw jobs go through the
 * transactional outbox, so a queue-send failure can't strand the draw (audit P1).
 * KYC status deliberately does NOT block buying (manual KYC is optional).
 */
ticketsRoute.post(
  "/:itemId/tickets",
  requireAuth("write"),
  // Item 6: buys bounded per user+IP (60/min); idempotency/balance/lock
  // semantics inside are unchanged.
  rateLimit({ scope: "ticket-buy", limiter: ticketBuyLimiter, key: "userIp" }),
  async (c) => {
    const telegramUser = c.var.telegramUser;
    const itemId = c.req.param("itemId");
    if (!isUuid(itemId)) return c.json({ error: "invalid_id" }, 400);
    const parsedBody = await parseSchemaBody(c.req, {
      quantity: { type: "integer", error: "invalid_quantity" },
      bundle: { type: "boolean", error: "invalid_bundle" },
      luckyNumbers: { type: "array", error: "invalid_lucky_numbers" },
      idempotencyKey: {
        type: "string",
        nullable: true,
        error: "invalid_idempotency_key",
      },
    });
    if (!parsedBody.ok) return c.json({ error: parsedBody.error, field: parsedBody.field }, 400);
    const body = parsedBody.body;

    const quantity = body.quantity as number;
    const bundle = body.bundle === true;
    if (bundle && quantity !== 5 && quantity !== 10) {
      return c.json({ error: "invalid_bundle_quantity" }, 400);
    }
    const lucky = (body.luckyNumbers as unknown[] | undefined) ?? [];
    if (
      lucky.length > quantity ||
      lucky.some((n) => !Number.isInteger(n) || (n as number) < 1) ||
      new Set(lucky).size !== lucky.length
    ) {
      return c.json({ error: "invalid_lucky_numbers" }, 400);
    }
    const luckyNumbers = lucky as number[];
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY_PER_PURCHASE) {
      return c.json({ error: "invalid_quantity" }, 400);
    }
    const idempotencyKey = body.idempotencyKey ?? c.req.header("Idempotency-Key");
    if (!isValidIdempotencyKey(idempotencyKey)) {
      return c.json(
        {
          error: "idempotency_key_required",
          message: "Send a client-generated idempotencyKey (8-128 chars).",
        },
        400,
      );
    }

    const sql = db(c);
    try {
      const result = await sql.begin(async (tx) => {
        const [buyer] = await tx<{ banned_at: Date | null; age_confirmed_at: Date | null }[]>`
        select banned_at, age_confirmed_at from users where telegram_id = ${telegramUser.id} for update
      `;

        const [prior] = await tx<
          { reference_id: string | null; metadata: Record<string, unknown> }[]
        >`
        select reference_id, metadata from wallet_transactions
        where user_id = ${telegramUser.id} and idempotency_key = ${idempotencyKey}
      `;
        if (prior) {
          if (
            prior.reference_id !== itemId ||
            prior.metadata?.quantity !== quantity ||
            Boolean(prior.metadata?.bundle) !== bundle ||
            JSON.stringify(prior.metadata?.luckyNumbers ?? []) !== JSON.stringify(luckyNumbers)
          ) {
            throw new RouteError(409, "idempotency_key_reused_with_different_request");
          }
          return {
            ticketNumbers: (prior.metadata.ticketNumbers as number[]) ?? [],
            luckyReplaced: (prior.metadata.luckyReplaced as number[]) ?? [],
            totalCostUsd: Number(prior.metadata.totalCostUsd ?? 0),
            replay: true,
            soldOut: false,
          };
        }

        // Banned users cannot buy (403 account_suspended); an idempotent replay
        // above still returns the original purchase. Reads are unaffected.
        if (buyer?.banned_at) throw new RouteError(403, "account_suspended");
        if (!buyer?.age_confirmed_at) throw new RouteError(403, "age_confirmation_required");
        const [item] = await tx<
          ItemRow[]
        >`select ${itemColumns(tx)} from items where id = ${itemId} for update`;
        if (!item) throw new RouteError(404, "item_not_found");
        // Raffle Hub self-dealing block (scenario 14): a sponsor can never
        // buy tickets in their own campaign.
        if (item.sponsor_id) {
          const [sponsor] = await tx<{ user_id: string }[]>`
            select user_id from sponsors where id = ${item.sponsor_id}
          `;
          if (sponsor && String(sponsor.user_id) === String(telegramUser.id)) {
            throw new RouteError(403, "self_buy_blocked");
          }
        }
        if (item.status !== "open") throw new RouteError(409, "item_not_open");
        if (item.is_paused) throw new RouteError(409, "item_paused");
        if (item.starts_at && new Date(item.starts_at).getTime() > Date.now()) {
          throw new RouteError(409, "item_not_started");
        }
        if (new Date(item.ends_at).getTime() <= Date.now()) throw new RouteError(409, "item_ended");

        const remaining = item.ticket_count - item.tickets_sold;
        if (quantity > remaining) throw new RouteError(409, "not_enough_tickets_remaining");

        if (luckyNumbers.some((n) => n > item.ticket_count)) {
          throw new RouteError(400, "invalid_lucky_numbers");
        }
        const [settingsRow] = await tx<
          Record<string, unknown>[]
        >`select * from platform_settings where id = true`;
        const e5e6 = referralSettingsFromRow(settingsRow ?? {});
        const discountBps = bundle ? bundleDiscountBps(quantity, e5e6) : 0;
        const totalCostUsd = bundle
          ? bundlePriceUsd(Number(item.ticket_price_usd), quantity, discountBps)
          : roundUsd(Number(item.ticket_price_usd) * quantity);
        // Responsible-play daily ticket-spend limit (user row already locked above,
        // so concurrent purchases serialize against the same usage figure).
        const breach = await checkTicketSpendLimit(tx, telegramUser.id, totalCostUsd);
        if (breach) throw new RouteError(403, breach.error, breach);
        const [wallet] = await tx<{ balance: string }[]>`
        select coalesce(sum(amount_usd), 0) as balance
        from wallet_transactions where user_id = ${telegramUser.id}
      `;
        if (!wallet || Number(wallet.balance) < totalCostUsd) {
          throw new RouteError(402, "insufficient_balance");
        }

        // Lucky numbers: item row lock serializes buys, so taken-check is race-free;
        // DB unique (item_id,ticket_number) is the backstop. Taken picks are replaced
        // with random remaining numbers + notice (luckyReplaced), never double-sold.
        const takenRows = await tx<{ ticket_number: number }[]>`
          select ticket_number from tickets where item_id = ${itemId}`;
        const taken = new Set(takenRows.map((r) => r.ticket_number));
        const chosen = luckyNumbers.filter((n) => !taken.has(n));
        const luckyReplaced = luckyNumbers.filter((n) => taken.has(n));
        const pool: number[] = [];
        for (let n = 1; n <= item.ticket_count; n++)
          if (!taken.has(n) && !chosen.includes(n)) pool.push(n);
        // Fill from lowest remaining: no-lucky buys keep today's sequential
        // assignment exactly; replaced picks get the next free numbers.
        const ticketNumbers = [...chosen, ...pool.slice(0, quantity - chosen.length)].sort(
          (a, b) => a - b,
        );
        await tx`
        insert into tickets ${tx(
          ticketNumbers.map((ticketNumber) => ({
            item_id: itemId,
            user_id: telegramUser.id,
            ticket_number: ticketNumber,
          })),
        )}
      `;
        const [updatedItem] = await tx<ItemRow[]>`
        update items
        set tickets_sold = tickets_sold + ${quantity},
            status = case when tickets_sold + ${quantity} >= ticket_count then 'sold_out' else status end
        where id = ${itemId}
        returning ${itemColumns(tx)}
      `;
        const [purchase] = await tx<{ id: string }[]>`
        insert into wallet_transactions (user_id, amount_usd, type, reference_id, idempotency_key, metadata)
        values (${telegramUser.id}, ${-totalCostUsd}, 'ticket_purchase', ${itemId}, ${idempotencyKey},
                ${tx.json({ quantity, ticketNumbers, totalCostUsd, bundle, discountBps, luckyNumbers, luckyReplaced })})
        returning id
      `;
        // E5: tier bonus to referrer, same tx, exactly-once via purchase-id key.
        // Self/circular: attribution blocks self; direct cycle (buyer referred the
        // referrer) earns nothing. Bonus type is spend-only (withdrawable lib must
        // exclude 'referral_tier_bonus' like other bonuses — flagged in report).
        const [ref] = await tx<{ referrer_id: string; active_buyers: string; circular: boolean }[]>`
          select r.referrer_id,
            (select count(distinct r2.referred_id) from referrals r2
              where r2.referrer_id = r.referrer_id and exists (
                select 1 from wallet_transactions wt where wt.user_id = r2.referred_id
                  and wt.type = 'ticket_purchase')) as active_buyers,
            exists (select 1 from referrals rc where rc.referrer_id = ${telegramUser.id}
              and rc.referred_id = r.referrer_id) as circular
          from referrals r where r.referred_id = ${telegramUser.id}`;
        if (
          ref &&
          String(ref.referrer_id) !== String(telegramUser.id) &&
          !ref.circular &&
          purchase
        ) {
          const { tier, bps } = referralTierFor(Number(ref.active_buyers), e5e6);
          const bonusUsd = referralTierBonusUsd(totalCostUsd, bps);
          if (bonusUsd > 0) {
            await tx`
              insert into wallet_transactions (user_id, amount_usd, type, reference_id, idempotency_key, metadata)
              values (${ref.referrer_id}, ${bonusUsd}, 'referral_tier_bonus', ${itemId},
                      ${`ref-tier:${purchase.id}`},
                      ${tx.json({ tier, bps, purchaseId: purchase.id, spendUsd: totalCostUsd })})
              on conflict (user_id, idempotency_key) where idempotency_key is not null do nothing`;
          }
        }
        const soldOut = updatedItem?.status === "sold_out";
        if (soldOut) await enqueueOutbox(tx, { type: "execute_draw", itemId });
        return {
          ticketNumbers,
          luckyReplaced,
          replay: false,
          soldOut,
          totalCostUsd,
        };
      });

      if (result.soldOut) {
        // Best-effort immediate dispatch; reconciler cron retries if this fails.
        dispatchOutboxSoon(sql, c.env);
      }
      return c.json(
        {
          ticketNumbers: result.ticketNumbers,
          luckyReplaced: result.luckyReplaced,
          totalCostUsd: result.totalCostUsd,
          idempotentReplay: result.replay,
        },
        result.replay ? 200 : 201,
      );
    } catch (err) {
      if (err instanceof RouteError) return routeErrorResponse(c, err);
      throw err;
    }
  },
);
