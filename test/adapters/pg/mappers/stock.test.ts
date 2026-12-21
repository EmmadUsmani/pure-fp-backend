import * as fc from "fast-check"
import { describe, expect, it } from "vitest"
import { settledHoldDetails, stockFromRows, stockToRows, type StockHoldRow, type StockItemRow } from "../../../../adapters/pg/mappers/index.ts"
import { ok } from "../../../../core/result.ts"
import type { StockItem } from "../../../../core/inventory/index.ts"
import { holdId, orderId, quantity, sku } from "../../../core/inventory/arbitraries.ts"
import { stockItems, versions } from "./arbitraries.ts"

const item: StockItem = {
  sku,
  onHand: quantity(7),
  holds: [{ holdId: holdId("h2"), orderId: orderId("o1"), quantity: quantity(2) }],
  settled: [
    { holdId: holdId("h1"), outcome: "released" },
    { holdId: holdId("h3"), outcome: "committed" },
  ],
}

const itemRow: StockItemRow = { sku, onHand: 7, version: 4 }
const activeRow: StockHoldRow = { sku, holdId: "h2", orderId: "o1", quantity: 2, state: "active" }

const corruption = (stored: StockItemRow, holdRows: readonly StockHoldRow[]) => {
  const result = stockFromRows(stored, holdRows)
  return result.ok ? undefined : result.error
}

describe("stockToRows", () => {
  it("writes active holds in full and settled holds as placeholders with their outcome", () => {
    expect(stockToRows(item, 4)).toEqual({
      item: itemRow,
      holds: [
        activeRow,
        { sku, holdId: "h1", ...settledHoldDetails, state: "released" },
        { sku, holdId: "h3", ...settledHoldDetails, state: "committed" },
      ],
    })
  })
})

describe("stock round trip", () => {
  it("fromRows(toRows(item)) is the item, for every state a command sequence reaches", async () => {
    await fc.assert(
      fc.property(stockItems, versions, (states, version) => {
        for (const state of states) {
          const rows = stockToRows(state, version)
          expect(rows.item.version).toBe(version)
          expect(stockFromRows(rows.item, rows.holds)).toEqual(ok(state))
        }
      }),
      { numRuns: 500 },
    )
  })

  it("reaches active, released and committed holds, so the round trip is not vacuous", async () => {
    const reached = (await fc.sample(stockItems, { numRuns: 300, seed: 1 })).flat()
    expect(reached.some(({ holds }) => holds.length > 0)).toBe(true)
    expect(reached.some(({ settled }) => settled.some(({ outcome }) => outcome === "released"))).toBe(true)
    expect(reached.some(({ settled }) => settled.some(({ outcome }) => outcome === "committed"))).toBe(true)
  })

  it("reads rows in any order: active holds and settled holds each keep the order they came in", () => {
    const { item: row, holds } = stockToRows(item, 1)
    const result = stockFromRows(row, [...holds].reverse())
    expect(result).toEqual(ok({ ...item, settled: [...item.settled].reverse() }))
  })
})

describe("stockFromRows", () => {
  it("accepts an item without holds", () => {
    expect(stockFromRows(itemRow, [])).toEqual(ok({ sku, onHand: 7, holds: [], settled: [] }))
  })

  it.each([
    ["a negative onHand", { ...itemRow, onHand: -1 }, [], "onHand"],
    ["an empty sku", { ...itemRow, sku: "" }, [], "Sku"],
    ["a hold of another sku", itemRow, [{ ...activeRow, sku: "other" }], "belongs to other"],
    ["an unknown hold state", itemRow, [{ ...activeRow, state: "lost" as never }], "state"],
    ["an empty hold id", itemRow, [{ ...activeRow, holdId: "" }], "HoldId"],
    ["an active hold without an order", itemRow, [{ ...activeRow, orderId: "" }], "OrderId"],
    ["an active hold with a negative quantity", itemRow, [{ ...activeRow, quantity: -2 }], "Quantity"],
  ] as const)("reports %s as corrupt", (_name, stored, holdRows, reason) => {
    expect(corruption(stored, holdRows)).toMatchObject({
      tag: "CorruptRow",
      table: "stock_items",
      key: stored.sku,
      reason: expect.stringContaining(reason),
    })
  })
})
