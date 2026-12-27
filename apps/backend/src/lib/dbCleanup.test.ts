import { describe, expect, it } from "vitest";
import { expandSections } from "@/lib/dbCleanup";

describe("expandSections", () => {
  it("adds required sections", () => {
    expect(expandSections(["sponsors"])?.sort()).toEqual(["listings", "money", "sponsors"]);
  });
  it("rejects empty or unknown input", () => {
    expect(expandSections([])).toBeNull();
    expect(expandSections(["admins"])).toBeNull();
    expect(expandSections(["toString"])).toBeNull();
  });
});
