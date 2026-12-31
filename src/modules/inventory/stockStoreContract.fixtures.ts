import { beforeEach, describe, expect, it } from "vitest"
import type { Handlers } from "@pure-fp-backend/framework/runtime"
import { emptyStock } from "./stock.pure.ts"
import { LoadStock, SaveStock } from "./requests.pure.ts"
import type { InventoryEvent, StockItem } from "./types.pure.ts"
import { holdId, orderId, quantity, sku } from "./arbitraries.fixtures.ts"
import { sku as skuOf } from "../orders/orders.fixtures.ts"
import { invoker } from "@pure-fp-backend/framework/testing"

/** A stock store under test, plus a way to read back every event it was asked to record, oldest first. */
export type StockStoreHarness = {
  readonly handlers: Handlers
  events(): Promise<readonly InventoryEvent[]>
}

const a = sku
const b = skuOf("sku-2")

const stocked: StockItem = { ...emptyStock(a), onHand: quantity(5) }
const holdA = { holdId: holdId("h1"), orderId: orderId("o1"), quantity: quantity(2) }
const holdB = { holdId: holdId("h2"), orderId: orderId("o2"), quantity: quantity(1) }
const held: StockItem = { ...stocked, holds: [holdA, holdB] }
const settled: StockItem = {
  ...stocked,
  onHand: quantity(3),
  holds: [holdB],
  settled: [{ holdId: holdA.holdId, outcome: "committed" }],
}

const restocked: InventoryEvent = { type: "Restocked", quantity: quantity(5) }
const reservedA: InventoryEvent = { type: "Reserved", hold: holdA }
const reservedB: InventoryEvent = { type: "Reserved", hold: holdB }
const committedA: InventoryEvent = { type: "Committed", holdId: holdA.holdId, quantity: holdA.quantity }

/** Hold order is not part of the contract: a store may return holds in any order. */
const canonical = (item: StockItem): StockItem => ({
  ...item,
  holds: [...item.holds].sort((x, y) => x.holdId.localeCompare(y.holdId)),
  settled: [...item.settled].sort((x, y) => x.holdId.localeCompare(y.holdId)),
})

/** The behaviour every implementation of `inventory/Load` and `inventory/Save` must have; `makeStore` runs before each test. */
export const stockStoreContract = (makeStore: () => Promise<StockStoreHarness> | StockStoreHarness): void => {
  const setup = {} as { store: StockStoreHarness; call: ReturnType<typeof invoker> }
  beforeEach(async () => {
    setup.store = await makeStore()
    setup.call = invoker(setup.store.handlers)
  })

  const load = async (key = a) => {
    const result = await setup.call(LoadStock, { sku: key })
    return result.ok ? { ...result.value, item: canonical(result.value.item) } : result
  }
  const save = (item: StockItem, expectedVersion: number, events: readonly InventoryEvent[] = []) =>
    setup.call(SaveStock, { item, expectedVersion, events })

  describe("stock store contract", () => {
    it("implements both inventory requests", () => {
      expect(Object.keys(setup.store.handlers).sort()).toEqual(["inventory/Load", "inventory/Save"])
    })

    it("loads an absent SKU as empty stock at version 0", async () => {
      expect(await load()).toEqual({ item: emptyStock(a), version: 0 })
    })

    it("saves a new item at version 1 and loads it back", async () => {
      expect(await save(stocked, 0, [restocked])).toEqual({ ok: true, value: { version: 1 } })
      expect(await load()).toEqual({ item: stocked, version: 1 })
    })

    it("stores active holds", async () => {
      await save(held, 0, [restocked, reservedA, reservedB])
      expect(await load()).toEqual({ item: canonical(held), version: 1 })
    })

    it("stores settled holds, and keeps the units that left the warehouse off the shelf", async () => {
      await save(held, 0)
      await save(settled, 1, [committedA])
      expect(await load()).toEqual({ item: canonical(settled), version: 2 })
    })

    it("bumps the version on each save and loads the latest state", async () => {
      await save(stocked, 0, [restocked])
      expect(await save(held, 1, [reservedA, reservedB])).toEqual({ ok: true, value: { version: 2 } })
      expect(await save(settled, 2, [committedA])).toEqual({ ok: true, value: { version: 3 } })
      expect(await load()).toEqual({ item: canonical(settled), version: 3 })
    })

    it("rejects a stale version and stores nothing", async () => {
      await save(stocked, 0, [restocked])
      expect(await save(held, 0, [reservedA])).toEqual({
        ok: false,
        error: { tag: "VersionConflict", expected: 0, actual: 1 },
      })
      expect(await load()).toEqual({ item: stocked, version: 1 })
      expect(await setup.store.events()).toEqual([restocked])
    })

    it("rejects an update of an SKU that does not exist, reporting version 0", async () => {
      expect(await save(stocked, 2, [restocked])).toEqual({
        ok: false,
        error: { tag: "VersionConflict", expected: 2, actual: 0 },
      })
      expect(await load()).toEqual({ item: emptyStock(a), version: 0 })
      expect(await setup.store.events()).toEqual([])
    })

    it("lets exactly one of two saves from the same version win", async () => {
      await save(stocked, 0, [restocked])
      const first = await save(held, 1, [reservedA, reservedB])
      const second = await save({ ...stocked, onHand: quantity(9) }, 1, [restocked])
      expect([first.ok, second.ok]).toEqual([true, false])
      expect(await load()).toEqual({ item: canonical(held), version: 2 })
    })

    it("keeps SKUs independent", async () => {
      await save(held, 0, [reservedA])
      const otherItem = { ...stocked, sku: b }
      expect(await save(otherItem, 0)).toEqual({ ok: true, value: { version: 1 } })
      expect(await load(b)).toEqual({ item: otherItem, version: 1 })
      expect(await load()).toEqual({ item: canonical(held), version: 1 })
    })

    it("records saved events in order, across saves and within one save", async () => {
      await save(held, 0, [restocked, reservedA, reservedB])
      await save(settled, 1, [committedA])
      expect(await setup.store.events()).toEqual([restocked, reservedA, reservedB, committedA])
    })
  })
}
