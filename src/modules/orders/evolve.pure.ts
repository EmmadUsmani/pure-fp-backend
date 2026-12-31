import { cancel, pay, place, reserve, ship } from "./transitions.pure.ts"
import type { Order, OrderEvent } from "./types.pure.ts"

/** An event that does not apply to the current state leaves it unchanged; `decide` never emits one. */
export const evolve = (state: Order | undefined, event: OrderEvent): Order | undefined => {
  switch (event.type) {
    case "OrderPlaced":
      return state === undefined ? place(event.orderId, event.lines, event.totalCents) : state
    case "OrderReserved":
      return state?.status === "pending" ? reserve(state, event.holdIds) : state
    case "OrderPaid":
      return state?.status === "reserved" ? pay(state, event.chargeId) : state
    case "OrderShipped":
      return state?.status === "paid" ? ship(state, event.shipmentId) : state
    case "OrderCancelled":
      return state?.status === "pending" || state?.status === "reserved" ? cancel(state, event.reason) : state
  }
}
