import { assertNever, err, ok, type Result } from "@pure-fp-backend/framework"
import { available, findHold, findSettled } from "./stock.pure.ts"
import type {
  Command,
  Commit,
  InventoryError,
  InventoryEvent,
  Release,
  Reserve,
  Restock,
  StockItem,
} from "./types.pure.ts"

type Decision = Result<InventoryError, readonly InventoryEvent[]>

const isPositive = (quantity: number): boolean => Number.isSafeInteger(quantity) && quantity > 0

const decideRestock = (state: StockItem, command: Restock): Decision =>
  !isPositive(command.quantity)
    ? err({ tag: "InvalidQuantity" })
    : !Number.isSafeInteger(state.onHand + command.quantity)
      ? err({ tag: "QuantityOverflow" })
      : ok([{ type: "Restocked", quantity: command.quantity }])

const decideReserve = (state: StockItem, command: Reserve): Decision => {
  if (!isPositive(command.quantity)) return err({ tag: "InvalidQuantity" })

  const active = findHold(state, command.holdId)
  if (active !== undefined) {
    // A retry of the same reservation is a no-op; reusing the id for anything else is a caller bug.
    return active.orderId === command.orderId && active.quantity === command.quantity
      ? ok([])
      : err({ tag: "ConflictingCommand", command: command.type })
  }

  const settled = findSettled(state, command.holdId)
  if (settled !== undefined) {
    return err(
      settled.outcome === "released"
        ? { tag: "HoldAlreadyReleased", holdId: command.holdId }
        : { tag: "HoldAlreadyCommitted", holdId: command.holdId },
    )
  }

  const remaining = available(state)
  return remaining < command.quantity
    ? err({ tag: "InsufficientStock", available: remaining, requested: command.quantity })
    : ok([
        {
          type: "Reserved",
          hold: { holdId: command.holdId, orderId: command.orderId, quantity: command.quantity },
        },
      ])
}

const decideRelease = (state: StockItem, command: Release): Decision => {
  if (findHold(state, command.holdId) !== undefined) {
    return ok([{ type: "Released", holdId: command.holdId }])
  }
  const settled = findSettled(state, command.holdId)
  if (settled === undefined) {
    // Releasing a hold that was never taken is a safe no-op: compensation may run
    // for a reserve that never happened (it failed or crashed before being recorded).
    return ok([])
  }
  return settled.outcome === "released" ? ok([]) : err({ tag: "HoldAlreadyCommitted", holdId: command.holdId })
}

const decideCommit = (state: StockItem, command: Commit): Decision => {
  const active = findHold(state, command.holdId)
  if (active !== undefined) {
    return ok([{ type: "Committed", holdId: command.holdId, quantity: active.quantity }])
  }
  const settled = findSettled(state, command.holdId)
  if (settled === undefined) return err({ tag: "HoldNotFound", holdId: command.holdId })
  return settled.outcome === "committed" ? ok([]) : err({ tag: "HoldAlreadyReleased", holdId: command.holdId })
}

export const decide = (state: StockItem, command: Command): Decision => {
  switch (command.type) {
    case "Restock":
      return decideRestock(state, command)
    case "Reserve":
      return decideReserve(state, command)
    case "Release":
      return decideRelease(state, command)
    case "Commit":
      return decideCommit(state, command)
    default:
      return assertNever(command)
  }
}
