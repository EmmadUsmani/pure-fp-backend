import { describe, expect, it } from "vitest"
import { memoryLiveEvents } from "./memory.ts"
import { memoryOrderStore } from "../orders/index.ts"
import type { VersionedOrderEvent } from "./orderEventSource.ts"
import { SaveOrder } from "../orders/index.pure.ts"
import { invoke } from "../../shared/invoke.fixtures.ts"
import { holds, o1, pending, reserved } from "../orders/orders.fixtures.ts"

const listening = async () => {
  const live = memoryLiveEvents()
  const heard: VersionedOrderEvent[] = []
  const handle = await live.source.listen((event) => heard.push(event))
  return { live, heard, handle }
}

describe("memoryLiveEvents", () => {
  it("tells every listener about what is published, until it is closed", async () => {
    const { live, heard, handle } = await listening()
    const second: VersionedOrderEvent[] = []
    await live.source.listen((event) => second.push(event))
    const event = { orderId: o1, event: { type: "OrderCancelled", reason: "customer" }, version: 2 } as const

    live.publish(event)
    await handle.close()
    live.publish(event)

    expect(heard).toEqual([event])
    expect(second).toEqual([event, event])
  })

  it("publishes each order save the store accepts, with the version the save returned, and nothing else", async () => {
    const { live, heard } = await listening()
    const handlers = live.observe(memoryOrderStore().handlers)
    const placed = { type: "OrderPlaced", orderId: o1, lines: pending.lines, totalCents: pending.totalCents } as const
    const reservation = { type: "OrderReserved", holdIds: holds } as const

    expect(await invoke(handlers, SaveOrder, { order: pending, expectedVersion: 0, events: [placed] })).toEqual({ ok: true, value: { version: 1 } })
    expect(await invoke(handlers, SaveOrder, { order: reserved, expectedVersion: 1, events: [reservation] })).toEqual({ ok: true, value: { version: 2 } })
    expect(await invoke(handlers, SaveOrder, { order: reserved, expectedVersion: 1, events: [reservation] })).toMatchObject({ ok: false })

    expect(heard.map(({ orderId, version, event }) => [orderId, version, event.type])).toEqual([
      [o1, 1, "OrderPlaced"],
      [o1, 2, "OrderReserved"],
    ])
  })

  it("leaves handlers that have no order store as they were", () => {
    expect(memoryLiveEvents().observe({})).toEqual({})
  })
})
