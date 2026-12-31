import { beforeEach, describe, expect, it } from "vitest"
import type { Handlers } from "@pure-fp-backend/framework/runtime"
import { LoadOrder, SaveOrder } from "./requests.pure.ts"
import type { Order, OrderEvent } from "./types.pure.ts"
import {
  cancelledFromPending,
  cancelledFromReserved,
  charge,
  holds,
  lines,
  o1,
  orderId,
  paid,
  pending,
  reserved,
  shipment,
  shipped,
  total,
} from "./orders.fixtures.ts"
import { invoker } from "@pure-fp-backend/framework/testing"

/** An order store under test, plus a way to read back every event it was asked to record, oldest first. */
export type OrderStoreHarness = {
  readonly handlers: Handlers
  events(): Promise<readonly OrderEvent[]>
}

const placed: OrderEvent = { type: "OrderPlaced", orderId: o1, lines, totalCents: total }
const reservedEvent: OrderEvent = { type: "OrderReserved", holdIds: holds }
const paidEvent: OrderEvent = { type: "OrderPaid", chargeId: charge }
const shippedEvent: OrderEvent = { type: "OrderShipped", shipmentId: shipment }
const cancelled: OrderEvent = { type: "OrderCancelled", reason: "customer" }

/** The behaviour every implementation of `orders/Load` and `orders/Save` must have; `makeStore` runs before each test. */
export const orderStoreContract = (makeStore: () => Promise<OrderStoreHarness> | OrderStoreHarness): void => {
  const setup = {} as { store: OrderStoreHarness; call: ReturnType<typeof invoker> }
  beforeEach(async () => {
    setup.store = await makeStore()
    setup.call = invoker(setup.store.handlers)
  })

  const load = (id = o1) => setup.call(LoadOrder, { orderId: id })
  const save = (order: Order, expectedVersion: number, events: readonly OrderEvent[] = []) =>
    setup.call(SaveOrder, { order, expectedVersion, events })

  describe("order store contract", () => {
    it("implements both order requests", () => {
      expect(Object.keys(setup.store.handlers).sort()).toEqual(["orders/Load", "orders/Save"])
    })

    it("loads an absent order as undefined at version 0", async () => {
      expect(await load()).toEqual({ ok: true, value: { order: undefined, version: 0 } })
    })

    it("saves a new order at version 1 and loads it back", async () => {
      expect(await save(pending, 0, [placed])).toEqual({ ok: true, value: { version: 1 } })
      expect(await load()).toEqual({ ok: true, value: { order: pending, version: 1 } })
    })

    it.each([
      ["pending", pending],
      ["reserved", reserved],
      ["paid", paid],
      ["shipped", shipped],
      ["cancelled from pending", cancelledFromPending],
      ["cancelled from reserved", cancelledFromReserved],
    ])("loads back a %s order exactly as it was saved", async (_status, order) => {
      await save(order, 0)
      expect(await load()).toEqual({ ok: true, value: { order, version: 1 } })
    })

    it("bumps the version on each save and loads the latest state", async () => {
      await save(pending, 0, [placed])
      expect(await save(reserved, 1, [reservedEvent])).toEqual({ ok: true, value: { version: 2 } })
      expect(await save(paid, 2, [paidEvent])).toEqual({ ok: true, value: { version: 3 } })
      expect(await load()).toEqual({ ok: true, value: { order: paid, version: 3 } })
    })

    it("rejects a stale version and stores nothing", async () => {
      await save(pending, 0, [placed])
      expect(await save(cancelledFromPending, 0, [cancelled])).toEqual({
        ok: false,
        error: { tag: "VersionConflict", expected: 0, actual: 1 },
      })
      expect(await load()).toEqual({ ok: true, value: { order: pending, version: 1 } })
      expect(await setup.store.events()).toEqual([placed])
    })

    it("rejects an expected version that is ahead of the stored one", async () => {
      await save(pending, 0, [placed])
      expect(await save(reserved, 5, [reservedEvent])).toEqual({
        ok: false,
        error: { tag: "VersionConflict", expected: 5, actual: 1 },
      })
      expect(await load()).toEqual({ ok: true, value: { order: pending, version: 1 } })
    })

    it("rejects an update of an order that does not exist, reporting version 0", async () => {
      expect(await save(pending, 1, [placed])).toEqual({
        ok: false,
        error: { tag: "VersionConflict", expected: 1, actual: 0 },
      })
      expect(await load()).toEqual({ ok: true, value: { order: undefined, version: 0 } })
      expect(await setup.store.events()).toEqual([])
    })

    it("lets exactly one of two saves from the same version win", async () => {
      await save(pending, 0, [placed])
      const first = await save(reserved, 1, [reservedEvent])
      const second = await save(cancelledFromPending, 1, [cancelled])
      expect([first.ok, second.ok]).toEqual([true, false])
      expect(await load()).toEqual({ ok: true, value: { order: reserved, version: 2 } })
    })

    it("keeps orders independent", async () => {
      await save(pending, 0, [placed])
      const other = { ...pending, id: orderId("o-2") }
      expect(await save(other, 0)).toEqual({ ok: true, value: { version: 1 } })
      expect(await load(other.id)).toEqual({ ok: true, value: { order: other, version: 1 } })
      expect(await load()).toEqual({ ok: true, value: { order: pending, version: 1 } })
    })

    it("records saved events in order, across saves and within one save", async () => {
      await save(pending, 0, [placed])
      await save(shipped, 1, [reservedEvent, paidEvent, shippedEvent])
      await save(cancelledFromPending, 2, [cancelled])
      expect(await setup.store.events()).toEqual([placed, reservedEvent, paidEvent, shippedEvent, cancelled])
    })

    it("records nothing for a save without events", async () => {
      await save(pending, 0)
      expect(await setup.store.events()).toEqual([])
    })
  })
}
