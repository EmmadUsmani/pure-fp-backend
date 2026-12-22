import { describe, expect, it } from "vitest"
import { IdempotencyKey, nonEmptyId, nonNegativeInt } from "../../src/core/brand.ts"

describe("brand constructors", () => {
  it("nonEmptyId accepts non-empty strings and rejects the empty one", () => {
    expect(IdempotencyKey("order-1/step")).toEqual({ ok: true, value: "order-1/step" })
    expect(nonEmptyId("Sku")("")).toEqual({ ok: false, error: { tag: "InvalidValue", kind: "Sku", value: "" } })
  })

  it("nonNegativeInt accepts non-negative safe integers only", () => {
    const quantity = nonNegativeInt("Quantity")
    expect(quantity(0)).toEqual({ ok: true, value: 0 })
    expect(quantity(-1).ok).toBe(false)
    expect(quantity(1.5).ok).toBe(false)
  })
})
