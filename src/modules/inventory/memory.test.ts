import { describe, expect, it } from "vitest"
import { memoryStockStore } from "./memory.ts"
import { emptyStock } from "./stock.pure.ts"
import { LoadStock, SaveStock } from "./requests.pure.ts"
import type { InventoryEvent, StockItem } from "./types.pure.ts"
import { quantity, sku } from "../orders/orders.fixtures.ts"
import { invoke } from "../../shared/invoke.fixtures.ts"
import { stockStoreContract } from "./stockStoreContract.fixtures.ts"

const a = sku("sku-a")
const stocked: StockItem = { ...emptyStock(a), onHand: quantity(5) }
const restocked: InventoryEvent = { type: "Restocked", quantity: quantity(5) }

describe("memoryStockStore", () => {
  it("implements both inventory requests", () => {
    expect(Object.keys(memoryStockStore().handlers).sort()).toEqual(["inventory/Load", "inventory/Save"])
  })

  it("loads an absent SKU as empty stock at version 0", async () => {
    const store = memoryStockStore()
    expect(await invoke(store.handlers, LoadStock, { sku: a })).toEqual({
      ok: true,
      value: { item: emptyStock(a), version: 0 },
    })
  })

  it("loads seeded items at version 1", async () => {
    const store = memoryStockStore([stocked])
    expect(await invoke(store.handlers, LoadStock, { sku: a })).toEqual({
      ok: true,
      value: { item: stocked, version: 1 },
    })
  })

  it("saves, bumps the version and logs the events", async () => {
    const store = memoryStockStore()
    expect(await invoke(store.handlers, SaveStock, { item: stocked, expectedVersion: 0, events: [restocked] })).toEqual({
      ok: true,
      value: { version: 1 },
    })
    expect(store.snapshot().get(a)).toEqual({ item: stocked, version: 1 })
    expect(store.savedEvents()).toEqual([restocked])
  })

  it("rejects a stale version and stores nothing", async () => {
    const store = memoryStockStore([stocked])
    const result = await invoke(store.handlers, SaveStock, { item: emptyStock(a), expectedVersion: 0, events: [restocked] })
    expect(result).toEqual({ ok: false, error: { tag: "VersionConflict", expected: 0, actual: 1 } })
    expect(store.snapshot().get(a)).toEqual({ item: stocked, version: 1 })
    expect(store.savedEvents()).toEqual([])
  })
})

describe("memory adapters", () => {
  stockStoreContract(() => {
    const store = memoryStockStore()
    return { handlers: store.handlers, events: async () => store.savedEvents() }
  })
})
