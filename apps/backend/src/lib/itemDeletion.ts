// Which listings an admin may delete. ADMIN_PURGE_LISTINGS=on (staging only)
// also allows removing ENDED listings, including sold and sponsored ones.
import type { ItemRow } from "@/lib/db/types";

const ENDED = new Set(["completed", "rerolled", "refunded"]);

export function deleteBlockReason(
  item: Pick<ItemRow, "status" | "tickets_sold" | "campaign_id">,
  purge: boolean,
): "campaign_locked" | "cannot_delete_item_with_sales" | null {
  if (purge && ENDED.has(item.status)) return null;
  if (item.campaign_id) return "campaign_locked";
  if (item.tickets_sold > 0) return "cannot_delete_item_with_sales";
  return null;
}
