import { assertNever } from "@pure-fp-backend/framework"
import type { Quantity } from "../../shared/brand.pure.ts"
import { findHold, findSettled } from "./stock.pure.ts"
import type { InventoryEvent, StockItem } from "./types.pure.ts"

/** The sum or difference of two valid quantities, once the caller has shown it stays in range. */
const quantity = (value: number): Quantity => value as Quantity

/** An event that does not apply to this state leaves it unchanged; `decide` never emits one. */
export const evolve = (state: StockItem, event: InventoryEvent): StockItem => {
  switch (event.type) {
    case "Restocked": {
      const onHand = state.onHand + event.quantity
      return Number.isSafeInteger(onHand) ? { ...state, onHand: quantity(onHand) } : state
    }
    case "Reserved":
      return findHold(state, event.hold.holdId) !== undefined || findSettled(state, event.hold.holdId) !== undefined
        ? state
        : { ...state, holds: [...state.holds, event.hold] }
    case "Released":
      return findHold(state, event.holdId) === undefined
        ? state
        : {
            ...state,
            holds: state.holds.filter((hold) => hold.holdId !== event.holdId),
            settled: [...state.settled, { holdId: event.holdId, outcome: "released" }],
          }
    case "Committed": {
      const hold = findHold(state, event.holdId)
      return hold === undefined || hold.quantity !== event.quantity
        ? state
        : {
            ...state,
            onHand: quantity(state.onHand - event.quantity),
            holds: state.holds.filter((held) => held.holdId !== event.holdId),
            settled: [...state.settled, { holdId: event.holdId, outcome: "committed" }],
          }
    }
    default:
      return assertNever(event)
  }
}
