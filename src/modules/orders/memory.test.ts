import { describe, expect, it } from "vitest"
import { memoryOrderStore } from "./memory.ts"
import { LoadOrder, SaveOrder } from "./requests.pure.ts"
import type { OrderEvent } from "./types.pure.ts"
import { cancelledFromPending, lines, o1, orderId, pending, total } from "./orders.fixtures.ts"
import { invoke } from "../../shared/invoke.fixtures.ts"
import { orderStoreContract } from "./orderStoreContract.fixtures.ts"

const placed: OrderEvent = { type: "OrderPlaced", orderId: o1, lines, totalCents: total }
const cancelled: OrderEvent = { type: "OrderCancelled", reason: "customer" }

describe("memoryOrderStore", () => {
  it("implements both order requests", () => {
    expect(Object.keys(memoryOrderStore().handlers).sort()).toEqual(["orders/Load", "orders/Save"])
  })

  it("loads an absent order as undefined at version 0", async () => {
    const store = memoryOrderStore()
    expect(await invoke(store.handlers, LoadOrder, { orderId: o1 })).toEqual({
      ok: true,
      value: { order: undefined, version: 0 },
    })
  })

  it("saves a new order at version 1 and loads it back", async () => {
    const store = memoryOrderStore()
    expect(await invoke(store.handlers, SaveOrder, { order: pending, expectedVersion: 0, events: [placed] })).toEqual({
      ok: true,
      value: { version: 1 },
    })
    expect(await invoke(store.handlers, LoadOrder, { orderId: o1 })).toEqual({
      ok: true,
      value: { order: pending, version: 1 },
    })
    expect(store.snapshot().get(o1)).toEqual({ order: pending, version: 1 })
  })

  it("bumps the version on each save", async () => {
    const store = memoryOrderStore()
    await invoke(store.handlers, SaveOrder, { order: pending, expectedVersion: 0, events: [placed] })
    expect(
      await invoke(store.handlers, SaveOrder, { order: cancelledFromPending, expectedVersion: 1, events: [cancelled] }),
    ).toEqual({ ok: true, value: { version: 2 } })
  })

  it("rejects a stale version and stores nothing", async () => {
    const store = memoryOrderStore()
    await invoke(store.handlers, SaveOrder, { order: pending, expectedVersion: 0, events: [placed] })
    expect(
      await invoke(store.handlers, SaveOrder, { order: cancelledFromPending, expectedVersion: 0, events: [cancelled] }),
    ).toEqual({ ok: false, error: { tag: "VersionConflict", expected: 0, actual: 1 } })
    expect(store.snapshot().get(o1)).toEqual({ order: pending, version: 1 })
    expect(store.savedEvents()).toEqual([placed])
  })

  it("rejects a save at version 0 for an order that already exists", async () => {
    const store = memoryOrderStore()
    await invoke(store.handlers, SaveOrder, { order: pending, expectedVersion: 0, events: [placed] })
    const result = await invoke(store.handlers, SaveOrder, { order: pending, expectedVersion: 5, events: [] })
    expect(result).toEqual({ ok: false, error: { tag: "VersionConflict", expected: 5, actual: 1 } })
  })

  it("appends saved events in order", async () => {
    const store = memoryOrderStore()
    await invoke(store.handlers, SaveOrder, { order: pending, expectedVersion: 0, events: [placed] })
    await invoke(store.handlers, SaveOrder, { order: cancelledFromPending, expectedVersion: 1, events: [cancelled] })
    expect(store.savedEvents()).toEqual([placed, cancelled])
  })

  it("keeps orders independent", async () => {
    const store = memoryOrderStore()
    await invoke(store.handlers, SaveOrder, { order: pending, expectedVersion: 0, events: [placed] })
    const other = { ...pending, id: orderId("o-2") }
    expect(await invoke(store.handlers, SaveOrder, { order: other, expectedVersion: 0, events: [] })).toEqual({
      ok: true,
      value: { version: 1 },
    })
    expect(store.snapshot().size).toBe(2)
  })
})

describe("memory adapters", () => {
  orderStoreContract(() => {
    const store = memoryOrderStore()
    return { handlers: store.handlers, events: async () => store.savedEvents() }
  })
})
