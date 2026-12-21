import { describe, expect, it } from "vitest"
import { LoadStock, SaveStock } from "../../../core/inventory/index.ts"
import { LoadOrder, SaveOrder } from "../../../core/orders/index.ts"
import { o1, pending, sku } from "../orders/fixtures.ts"

describe("storage requests", () => {
  it("have stable type names", () => {
    expect([LoadOrder.type, SaveOrder.type, LoadStock.type, SaveStock.type]).toEqual([
      "orders/Load",
      "orders/Save",
      "inventory/Load",
      "inventory/Save",
    ])
  })

  it("build plain, serialisable requests", () => {
    const requests = [
      LoadOrder.make({ orderId: o1 }),
      SaveOrder.make({ order: pending, expectedVersion: 0, events: [] }),
      LoadStock.make({ sku: sku("sku-a") }),
    ]
    expect(JSON.parse(JSON.stringify(requests))).toEqual(requests)
  })
})
