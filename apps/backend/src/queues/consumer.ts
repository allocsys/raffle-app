import postgres from "postgres";
import type { Env, DrawQueueMessage } from "@/lib/env";
import { createDbClient } from "@/lib/db/client";
import type { ItemRow, WalletTopupRequestRow } from "@/lib/db/types";
import { getProvider, FIRST_CHARGE_BONUS_PCT } from "@/lib/payments/providers";

// Consumes DRAW_QUEUE (see wrangler.toml [[queues.consumers]]). Cloudflare Queues, not BullMQ,
// per plan.md Tech Stack — Async jobs (Workers don't run long-lived Node processes).
export async function handleQueueBatch(batch: MessageBatch<DrawQueueMessage>, env: Env): Promise<void> {
  for (const message of batch.messages) {
    try {
      await handleMessage(message.body, env);
      message.ack();
    } catch (err) {
      console.error("queue message failed", message.body, err);
      message.retry();
    }
  }
}

async function handleMessage(body: DrawQueueMessage, env: Env): Promise<void> {
  switch (body.type) {
    case "execute_draw":
      return executeDraw(body.itemId, env);
    case "poll_payment_confirmation":
      return pollPaymentConfirmation(body.topupRequestId, env);
  }
}

async function pollPaymentConfirmation(topupRequestId: string, env: Env): Promise<void> {
  const sql = createDbClient(env);

  // Load top-up request row (Hyperdrive cache-bust comment)
  const [request] = await sql<WalletTopupRequestRow[]>`
    select * from wallet_topup_requests
    where id = ${topupRequestId}
    -- cache-bust: now()
  `;

  if (!request || request.status !== "pending") {
    return; // Already resolved or not found (idempotency guard)
  }

  const provider = getProvider(request.method, request.gateway ?? undefined);
  const confirmation = await provider.checkConfirmation(request);

  if (!confirmation.confirmed || confirmation.amountUsd === undefined) {
    // Not confirmed yet: re-enqueue the same message onto DRAW_QUEUE to poll again later.
    // NOTE: A real implementation would want exponential backoff / a max-attempts expiry,
    // which is out of scope here.
    await env.DRAW_QUEUE.send({
      type: "poll_payment_confirmation",
      topupRequestId,
    });
    return;
  }

  // Extracted to plain locals *before* entering the transaction closure below: TS discards
  // narrowing of a captured object's properties (confirmation.amountUsd) across a function-
  // literal boundary, since it can't prove the object isn't mutated between the guard above and
  // whenever the closure actually runs -- but a plain local const's own narrowed type IS retained
  // inside a closure, so re-binding to locals here is what makes the `number` (not
  // `number | undefined`) type available inside sql.begin() below.
  const confirmedAmountUsd = confirmation.amountUsd;
  const confirmedProviderRef = confirmation.providerRef ?? request.provider_ref;

  // Confirmed: insert ledger entries and update request status in a single transaction
  await sql.begin(async (tx) => {
    // Re-check status inside transaction with lock to prevent concurrent races
    const [lockedReq] = await tx<WalletTopupRequestRow[]>`
      select * from wallet_topup_requests where id = ${topupRequestId} for update
    `;
    if (!lockedReq || lockedReq.status !== "pending") return;

    const txType =
      request.method === "usdt" || request.method === "bnb"
        ? "topup_crypto"
        : request.method === "stars"
        ? "topup_stars"
        : "topup_irr";

    const amountUsd = confirmedAmountUsd;
    const providerRef = confirmedProviderRef;

    // 1. Insert main top-up transaction
    await tx`
      insert into wallet_transactions (user_id, amount_usd, type, reference_id, metadata)
      values (${request.user_id}, ${amountUsd}, ${txType}, ${request.id}, ${tx.json({ providerRef })} )
    `;

    // 2. Check whether user has any prior top-up transaction before this one
    const [priorTopup] = await tx<{ count: string }[]>`
      select count(*) as count
      from wallet_transactions
      where user_id = ${request.user_id}
        and type in ('topup_crypto', 'topup_stars', 'topup_irr')
        and id != (select id from wallet_transactions where reference_id = ${request.id} order by created_at desc limit 1)
      -- cache-bust: now()
    `;

    const isFirstEver = Number(priorTopup?.count ?? "0") === 0;

    if (isFirstEver) {
      const bonusAmount = amountUsd * FIRST_CHARGE_BONUS_PCT;
      await tx`
        insert into wallet_transactions (user_id, amount_usd, type, reference_id, metadata)
        values (${request.user_id}, ${bonusAmount}, 'first_charge_bonus', ${request.id}, ${tx.json({ baseTopupId: request.id })} )
      `;
    }

    // 3. Update top-up request status
    await tx`
      update wallet_topup_requests
      set status = 'confirmed',
          amount_usd = ${amountUsd},
          provider_ref = ${providerRef},
          confirmed_at = now()
      where id = ${topupRequestId}
    `;
  });
}

// Cron entry point (see wrangler.toml [triggers] and src/index.ts's `scheduled` export). Until
// this existed, an item that missed its deadline without fully selling out had NO trigger
// anywhere in the codebase — executeDraw's reroll/refund branch was unreachable dead code in
// production; tickets.ts only ever enqueues execute_draw on a full sell-out (status='sold_out').
// Atomically claims each past-deadline item (open -> drawing) in one statement so a last-second
// ticket purchase can't race past the deadline: tickets.ts only sells while status='open', so
// flipping to 'drawing' here immediately blocks further purchases on that item.
export async function checkDeadlines(env: Env): Promise<void> {
  const sql = createDbClient(env);
  const claimed = await sql<{ id: string }[]>`
    update items
    set status = 'drawing'
    where status = 'open' and ends_at <= now()
    returning id
  `;
  for (const { id } of claimed) {
    await env.DRAW_QUEUE.send({ type: "execute_draw", itemId: id });
  }
}

// Pure decision logic (no DB), split out so it's unit-testable on its own. Two ways an item
// arrives in executeDraw below:
//   - status = 'sold_out': tickets.ts enqueues this the instant tickets_sold hits ticket_count.
//     Always a full sell-out, so tickets_sold >= reroll_threshold trivially -- always resolves
//     as a normal completed draw among every ticket sold, never reroll/refund.
//   - status = 'drawing': checkDeadlines above claimed this item because its deadline passed
//     before it sold out. Decided by reroll_threshold, per plan.md Trust & Fairness ("if tickets
//     sold reach the item's reroll threshold or more, the draw proceeds anyway among the tickets
//     already sold ... below the threshold, all tickets for that item are refunded in full"):
//     tickets_sold >= reroll_threshold -> reroll (draw a winner among the smaller pool already
//     sold); below it -> full refund, no draw at all. (The previous version of this function had
//     this comparison inverted, and had no refund branch at all.)
export type DrawOutcome = "complete" | "reroll" | "refund";

export function decideDrawOutcome(
  item: Pick<ItemRow, "status" | "tickets_sold" | "reroll_threshold">,
): DrawOutcome | null {
  if (item.status === "sold_out") return "complete";
  if (item.status === "drawing") {
    return item.tickets_sold >= item.reroll_threshold ? "reroll" : "refund";
  }
  return null; // already resolved, or not actually ready (idempotency guard)
}

// `seed` here is a placeholder — the actual verifiable-randomness mechanism (commit-reveal,
// on-chain VRF, trusted RNG) is still an open question in plan.md; this executeDraw function is
// the integration point once that's decided, not the final algorithm.
async function executeDraw(itemId: string, env: Env): Promise<void> {
  const sql = createDbClient(env);

  await sql.begin(async (tx) => {
    const [item] = await tx<ItemRow[]>`select * from items where id = ${itemId} for update`;
    if (!item) return;

    const outcome = decideDrawOutcome(item);
    if (!outcome) return; // already handled, or not actually ready

    if (outcome === "refund") {
      await refundItem(tx, item);
      return;
    }

    // "complete" (full sell-out) and "reroll" (deadline-triggered, but cleared the threshold)
    // both draw a real winner among the tickets actually sold -- only the resulting status and
    // wording differ, not the selection mechanism.
    await drawWinner(tx, item, outcome === "complete" ? "completed" : "rerolled");
  });
}

async function drawWinner(
  tx: postgres.TransactionSql,
  item: ItemRow,
  resolvedStatus: "completed" | "rerolled",
): Promise<void> {
  const seed = crypto.randomUUID();
  // Placeholder selection: uniform over sold tickets, seeded by `seed`. Replace with the chosen
  // verifiable-randomness mechanism before launch. Ticket numbers are contiguous 1..tickets_sold
  // (see tickets.ts), so this always lands on an actually-sold ticket, whether tickets_sold is
  // the full ticket_count (sell-out) or a smaller reroll pool (deadline-triggered reroll).
  const winningTicketNumber = 1 + (hashSeedToInt(seed) % item.tickets_sold);

  const [winningTicket] = await tx<{ user_id: string }[]>`
    select user_id from tickets where item_id = ${item.id} and ticket_number = ${winningTicketNumber}
  `;

  await tx`update items set status = ${resolvedStatus} where id = ${item.id}`;
  await tx`
    insert into draws (item_id, winning_ticket_number, winner_user_id, status, seed, completed_at)
    values (${item.id}, ${winningTicketNumber}, ${winningTicket?.user_id ?? null}, ${resolvedStatus}, ${seed}, now())
    on conflict (item_id) do update
      set winning_ticket_number = excluded.winning_ticket_number,
          winner_user_id = excluded.winner_user_id,
          status = excluded.status,
          seed = excluded.seed,
          completed_at = now()
  `;

  if (winningTicket) {
    await tx`
      insert into wallet_transactions (user_id, amount_usd, type, reference_id)
      values (${winningTicket.user_id}, ${Number(item.value_usd)}, 'payout', ${item.id})
    `;
  }
}

// No `draws` row is created here -- the draws.status check constraint only allows
// 'pending'/'completed'/'rerolled' (no draw ever happens on a refund, so there's nothing to
// record there). items.status = 'refunded' is the sole record of this outcome (plan.md Trust &
// Fairness: below-threshold-at-deadline -> full refund, no draw). Refunds every buyer of this
// item in full, grouped per user (a buyer who bought multiple tickets gets one summed credit,
// not one row per ticket).
async function refundItem(tx: postgres.TransactionSql, item: ItemRow): Promise<void> {
  await tx`update items set status = 'refunded' where id = ${item.id}`;
  await tx`
    insert into wallet_transactions (user_id, amount_usd, type, reference_id)
    select user_id, count(*) * ${Number(item.ticket_price_usd)}::numeric, 'refund', ${item.id}
    from tickets
    where item_id = ${item.id}
    group by user_id
  `;
}

export function hashSeedToInt(seed: string): number {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return hash;
}
