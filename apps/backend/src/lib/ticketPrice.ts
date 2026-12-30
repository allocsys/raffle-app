import type postgres from "postgres";
import { roundUsd } from "@/lib/economics";

/** The fixed toman ticket price and its USD equivalent at the current rate. */
export async function loadTicketPrice(
  sql: postgres.Sql | postgres.TransactionSql,
): Promise<{ toman: number; usd: number }> {
  const [row] = await sql<{ ticket_price_toman: number; usd_to_toman_rate: string }[]>`
    select ticket_price_toman, usd_to_toman_rate from platform_settings where id = true`;
  return ticketPriceFrom(row);
}

export function ticketPriceFrom(row?: {
  ticket_price_toman: number | string;
  usd_to_toman_rate: number | string;
}): { toman: number; usd: number } {
  const toman = Number(row?.ticket_price_toman);
  const rate = Number(row?.usd_to_toman_rate);
  if (!(toman > 0) || !(rate > 0)) throw new Error("ticket price is not configured");
  return { toman, usd: Math.max(0.01, roundUsd(toman / rate)) };
}
