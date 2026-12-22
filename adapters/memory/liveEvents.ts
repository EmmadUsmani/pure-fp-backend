import type { PayloadOf } from "@pure-fp-backend/framework"
import type { OrderEventSource, VersionedOrderEvent } from "../../app/live/orderEventSource.ts"
import { handler, type Handler, type Handlers } from "@pure-fp-backend/framework/runtime"
import { SaveOrder } from "../../core/orders/index.ts"
import type { VersionConflict } from "../../core/storage.ts"

type SaveOrderHandler = Handler<PayloadOf<ReturnType<typeof SaveOrder.make>>, VersionConflict, { readonly version: number }>

export type MemoryLiveEvents = {
  readonly source: OrderEventSource
  /** Reports an event to every listener, in call order. */
  publish(event: VersionedOrderEvent): void
  /**
   * The same handlers, except that each order save which the store accepts is also published, with the version the
   * save returned. A domain decision emits at most one event, so one saved change is one event at one version.
   */
  observe(handlers: Handlers): Handlers
}

/** An order event source that lives in this process: the tests and the in-memory application publish to it directly. */
export const memoryLiveEvents = (): MemoryLiveEvents => {
  const listeners = new Set<(event: VersionedOrderEvent) => void>()
  const publish = (event: VersionedOrderEvent): void => {
    listeners.forEach((listener) => listener(event))
  }

  return {
    source: {
      listen: async (onEvent) => {
        listeners.add(onEvent)
        return { close: async () => void listeners.delete(onEvent) }
      },
    },
    publish,
    observe: (handlers) => {
      const save = handlers[SaveOrder.type] as SaveOrderHandler | undefined
      if (save === undefined) return handlers
      return {
        ...handlers,
        ...handler(SaveOrder, async (payload, context) => {
          const saved = await save(payload, context)
          if (saved.ok) {
            payload.events.forEach((event) => publish({ orderId: payload.order.id, event, version: saved.value.version }))
          }
          return saved
        }),
      }
    },
  }
}
