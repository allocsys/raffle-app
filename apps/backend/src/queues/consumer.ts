import type { Env, DrawQueueMessage } from "@/lib/env";
import { createDbClient } from "@/lib/db/client";
import type { ItemRow } from "@/lib/db/types";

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
      // Stub: on-chain confirmation polling for crypto top-ups (plan.md Payments — Wallet
      // Top-Up: USDT/TRC20, BNB/BEP20). Not yet implemented — needs a chosen chain-data
      // provider, which is out of scope for this scaffold pass.
      return;
  }
}

// Uses the item's stored `reroll_threshold` (computed at listing time from its margin, per
// plan.md Trust & Fairness / Admin Panel) to decide sold-out-with-a-winner vs. reroll-with-fewer
// tickets. `seed` here is a placeholder — the actual verifiable-randomness mechanism
// (commit-reveal, on-chain VRF, trusted RNG) is still an open question in plan.md; this
// executeDraw function is the integration point once that's decided, not the final algorithm.
async function executeDraw(itemId: string, env: Env): Promise<void> {
  const sql = createDbClient(env);

  await sql.begin(async (tx) => {
    const [item] = await tx<ItemRow[]>`select * from items where id = ${itemId} for update`;
    if (!item || item.status !== "sold_out") return; // already handled, or not actually ready

    if (item.tickets_sold < item.reroll_threshold) {
      await tx`update items set status = 'rerolled' where id = ${itemId}`;
      await tx`
        insert into draws (item_id, status, seed) values (${itemId}, 'rerolled', ${crypto.randomUUID()})
        on conflict (item_id) do update set status = 'rerolled'
      `;
      return;
    }

    const seed = crypto.randomUUID();
    // Placeholder selection: uniform over sold tickets, seeded by `seed`. Replace with the
    // chosen verifiable-randomness mechanism before launch.
    const winningTicketNumber = 1 + (hashSeedToInt(seed) % item.tickets_sold);

    const [winningTicket] = await tx<{ user_id: string }[]>`
      select user_id from tickets where item_id = ${itemId} and ticket_number = ${winningTicketNumber}
    `;

    await tx`update items set status = 'completed' where id = ${itemId}`;
    await tx`
      insert into draws (item_id, winning_ticket_number, winner_user_id, status, seed, completed_at)
      values (${itemId}, ${winningTicketNumber}, ${winningTicket?.user_id ?? null}, 'completed', ${seed}, now())
      on conflict (item_id) do update
        set winning_ticket_number = excluded.winning_ticket_number,
            winner_user_id = excluded.winner_user_id,
            status = 'completed',
            seed = excluded.seed,
            completed_at = now()
    `;

    if (winningTicket) {
      await tx`
        insert into wallet_transactions (user_id, amount_usd, type, reference_id)
        values (${winningTicket.user_id}, ${Number(item.value_usd)}, 'payout', ${itemId})
      `;
    }
  });
}

function hashSeedToInt(seed: string): number {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return hash;
}
