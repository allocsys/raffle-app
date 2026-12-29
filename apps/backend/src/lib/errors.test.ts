import { describe, expect, it } from "vitest";
import { errorBody, errorMessage, RouteError, routeErrorExtras } from "./errors";

describe("errors", () => {
  it("message fallback humanizes code", () => {
    expect(errorMessage("some_unknown_code")).toBe("Some unknown code.");
  });
  it("body envelope with extras", () => {
    const b = errorBody("invalid_bundle_quantity", "req1", { quantity: 3 });
    expect(b.error).toBe("invalid_bundle_quantity");
    expect(b.requestId).toBe("req1");
    expect(b.details).toEqual({ quantity: 3 });
    expect(typeof b.message).toBe("string");
  });
  it("explicit message wins", () => {
    expect(errorBody("x_code", "r", { message: "hi" }).message).toBe("hi");
  });
  it("route error extras", () => {
    const e = new RouteError(400, "bad_thing", undefined, { a: 1 });
    expect(e.status).toBe(400);
    expect(routeErrorExtras(e)).toEqual({ a: 1 });
  });
});
