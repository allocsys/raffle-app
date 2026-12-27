import { describe, expect, it } from "vitest";
import { deleteBlockReason } from "@/lib/itemDeletion";

const sponsored = { status: "refunded" as const, tickets_sold: 0, campaign_id: "c1" };

describe("deleteBlockReason", () => {
  it("keeps sponsored and sold listings locked by default", () => {
    expect(deleteBlockReason(sponsored, false)).toBe("campaign_locked");
    expect(deleteBlockReason({ ...sponsored, campaign_id: null, tickets_sold: 2 }, false)).toBe(
      "cannot_delete_item_with_sales",
    );
  });

  it("lets purge mode delete ended listings only", () => {
    expect(deleteBlockReason({ ...sponsored, tickets_sold: 5 }, true)).toBeNull();
    expect(deleteBlockReason({ ...sponsored, status: "open" }, true)).toBe("campaign_locked");
  });
});
