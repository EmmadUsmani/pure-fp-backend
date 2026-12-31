import { ok } from "@pure-fp-backend/framework"
import type { OrderId } from "../../shared/brand.pure.ts"
import type { Order, OrderEvent } from "./types.pure.ts"
import { LoadOrder, SaveOrder } from "./requests.pure.ts"
import { combineHandlers, handler, type Handlers } from "@pure-fp-backend/framework/runtime"
import { versionedStore } from "../../shared/memoryVersionedStore.ts"

export type MemoryOrderStore = {
  readonly handlers: Handlers
  snapshot(): ReadonlyMap<OrderId, { readonly order: Order; readonly version: number }>
  savedEvents(): readonly OrderEvent[]
}

export const memoryOrderStore = (): MemoryOrderStore => {
  const store = versionedStore<OrderId, Order>()
  const log: OrderEvent[] = []

  return {
    handlers: combineHandlers(
      handler(LoadOrder, async ({ orderId }) => {
        const stored = store.load(orderId)
        return ok({ order: stored?.value, version: stored?.version ?? 0 })
      }),
      handler(SaveOrder, async ({ order, expectedVersion, events }) => {
        const saved = store.save(order.id, order, expectedVersion)
        if (saved.ok) log.push(...events)
        return saved
      }),
    ),
    snapshot: () =>
      new Map([...store.entries()].map(([orderId, { value, version }]) => [orderId, { order: value, version }])),
    savedEvents: () => [...log],
  }
}
