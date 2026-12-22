import { describe, expect, it } from "vitest"
import { markShippedInput, shipmentDispatchedSchema } from "../../../adapters/rabbit/index.ts"

const validate = (value: unknown) => shipmentDispatchedSchema["~standard"].validate(value)

describe("shipmentDispatchedSchema", () => {
  it("decodes a dispatch event into branded ids", async () => {
    const result = await validate({ orderId: "o-1", shipmentId: "s-1", dispatchedAt: "2026-01-01T00:00:00.000Z", carrier: "ignored" })
    expect(result).toEqual({ value: { orderId: "o-1", shipmentId: "s-1", dispatchedAt: "2026-01-01T00:00:00.000Z" } })
  })

  it.each([
    ["an empty order id", { orderId: "", shipmentId: "s-1", dispatchedAt: "t" }],
    ["an empty shipment id", { orderId: "o-1", shipmentId: "", dispatchedAt: "t" }],
    ["a missing shipment id", { orderId: "o-1", dispatchedAt: "t" }],
    ["a numeric order id", { orderId: 1, shipmentId: "s-1", dispatchedAt: "t" }],
    ["a body that is not an object", "shipped"],
  ])("rejects %s", async (_name, value) => {
    expect((await validate(value)).issues).toBeDefined()
  })

  it("selects what the workflow takes", async () => {
    const result = await validate({ orderId: "o-1", shipmentId: "s-1", dispatchedAt: "t" })
    if (result.issues !== undefined) throw new Error("expected a valid event")
    expect(markShippedInput(result.value)).toEqual({ orderId: "o-1", shipmentId: "s-1" })
  })
})
