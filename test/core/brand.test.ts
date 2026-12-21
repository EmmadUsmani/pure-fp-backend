import * as fc from "fast-check"
import { describe, expect, it } from "vitest"
import { Cents, OrderId, Quantity } from "../../core/brand.ts"

describe("branded constructors", () => {
  it("accept non-empty ids and reject empty ones", () => {
    expect(OrderId("o-1")).toEqual({ ok: true, value: "o-1" })
    expect(OrderId("")).toEqual({ ok: false, error: { tag: "InvalidValue", kind: "OrderId", value: "" } })
  })

  it("accept exactly the non-negative safe integers as Cents and Quantity", async () => {
    // fast-check 5's assert always returns a Promise; without await a failing property passes silently.
    await fc.assert(
      fc.property(fc.double(), (n) => {
        const valid = Number.isSafeInteger(n) && n >= 0
        expect(Cents(n).ok).toBe(valid)
        expect(Quantity(n).ok).toBe(valid)
      }),
    )
    expect(Cents(1999).ok).toBe(true)
  })
})
