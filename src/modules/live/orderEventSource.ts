import type { OrderId } from "../../shared/brand.pure.ts"
import type { OrderEvent } from "../orders/index.pure.ts"

/**
 * An event of one order, with the order's `version` once the event was applied: the optimistic-concurrency counter
 * that every saved change bumps, so versions of one order are consecutive and a snapshot carries the same counter.
 */
export type VersionedOrderEvent = {
  readonly orderId: OrderId
  readonly event: OrderEvent
  readonly version: number
}

/**
 * Where the live hub learns about order changes. Events of one order arrive in version order; an event may arrive
 * more than once (the hub's connections drop repeats), and one that is missed is lost to the connections watching.
 */
export type OrderEventSource = {
  /** Calls `onEvent` for every event from now on, and stops when the returned handle is closed. */
  listen(onEvent: (event: VersionedOrderEvent) => void): Promise<{ close(): Promise<void> }>
}
