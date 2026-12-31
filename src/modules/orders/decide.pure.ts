import { err, flatMap, ok, type Result } from "@pure-fp-backend/framework"
import { Cents } from "../../shared/brand.pure.ts"
import type {
  CancelOrder,
  Command,
  InvalidLine,
  InvalidLineReason,
  MarkPaid,
  MarkReserved,
  MarkShipped,
  Order,
  OrderError,
  OrderEvent,
  OrderLine,
  PlaceOrder,
} from "./types.pure.ts"

type Decision = Result<OrderError, readonly OrderEvent[]>

const accept = (event: OrderEvent): Decision => ok([event])

/** The command's effect is already in the state: a retry, so nothing to emit. */
const alreadyDone: Decision = ok([])

const invalidTransition = (order: Order, command: Command): Decision =>
  err({ tag: "InvalidTransition", from: order.status, command: command.type })

const conflicting = (command: Command): Decision => err({ tag: "ConflictingCommand", command: command.type })

const sameItems = <A>(left: readonly A[], right: readonly A[]): boolean =>
  left.length === right.length && left.every((item, index) => item === right[index])

const sameLine = (left: OrderLine, right: OrderLine | undefined): boolean =>
  right !== undefined &&
  left.sku === right.sku &&
  left.quantity === right.quantity &&
  left.unitPriceCents === right.unitPriceCents

const sameLines = (left: readonly OrderLine[], right: readonly OrderLine[]): boolean =>
  left.length === right.length && left.every((line, index) => sameLine(line, right[index]))

const lineProblem = (
  lines: readonly OrderLine[],
  line: OrderLine,
  index: number,
): InvalidLineReason | undefined => {
  if (line.quantity === 0) return "zeroQuantity"
  return lines.findIndex((other) => other.sku === line.sku) < index ? "duplicateSku" : undefined
}

const firstInvalidLine = (lines: readonly OrderLine[]): InvalidLine | undefined =>
  lines
    .flatMap((line, index): readonly InvalidLine[] => {
      const reason = lineProblem(lines, line, index)
      return reason === undefined ? [] : [{ tag: "InvalidLine", index, reason }]
    })
    .at(0)

/** Validates the lines and prices them; a total that is not a safe integer is an overflow. */
const priceLines = (lines: readonly OrderLine[]): Result<OrderError, Cents> => {
  if (lines.length === 0) return err({ tag: "EmptyOrder" })
  const invalid = firstInvalidLine(lines)
  if (invalid !== undefined) return err(invalid)
  const total = Cents(lines.reduce((sum, line) => sum + line.quantity * line.unitPriceCents, 0))
  return total.ok ? total : err({ tag: "TotalOverflow" })
}

const decidePlace = (state: Order | undefined, command: PlaceOrder): Decision => {
  if (state !== undefined) {
    return state.id === command.orderId && sameLines(state.lines, command.lines)
      ? alreadyDone
      : err({ tag: "OrderAlreadyExists" })
  }
  return flatMap(priceLines(command.lines), (totalCents) =>
    accept({ type: "OrderPlaced", orderId: command.orderId, lines: command.lines, totalCents }),
  )
}

const decideReserve = (order: Order, command: MarkReserved): Decision => {
  switch (order.status) {
    case "pending":
      return accept({ type: "OrderReserved", holdIds: command.holdIds })
    case "reserved":
      return sameItems(order.holdIds, command.holdIds) ? alreadyDone : conflicting(command)
    case "paid":
    case "shipped":
    case "cancelled":
      return invalidTransition(order, command)
  }
}

const decidePay = (order: Order, command: MarkPaid): Decision => {
  switch (order.status) {
    case "reserved":
      return accept({ type: "OrderPaid", chargeId: command.chargeId })
    case "paid":
    case "shipped":
      return order.chargeId === command.chargeId ? alreadyDone : conflicting(command)
    case "pending":
    case "cancelled":
      return invalidTransition(order, command)
  }
}

const decideShip = (order: Order, command: MarkShipped): Decision => {
  switch (order.status) {
    case "paid":
      return accept({ type: "OrderShipped", shipmentId: command.shipmentId })
    case "shipped":
      return order.shipmentId === command.shipmentId ? alreadyDone : conflicting(command)
    case "pending":
    case "reserved":
    case "cancelled":
      return invalidTransition(order, command)
  }
}

const decideCancel = (order: Order, command: CancelOrder): Decision => {
  switch (order.status) {
    case "pending":
    case "reserved":
      return accept({ type: "OrderCancelled", reason: command.reason })
    case "cancelled":
      return alreadyDone
    case "paid":
    case "shipped":
      return invalidTransition(order, command)
  }
}

const withOrder = (state: Order | undefined, decideOn: (order: Order) => Decision): Decision =>
  state === undefined ? err({ tag: "OrderNotFound" }) : decideOn(state)

/** Every command is idempotent: replaying one that already took effect yields no events. */
export const decide = (state: Order | undefined, command: Command): Decision => {
  switch (command.type) {
    case "PlaceOrder":
      return decidePlace(state, command)
    case "MarkReserved":
      return withOrder(state, (order) => decideReserve(order, command))
    case "MarkPaid":
      return withOrder(state, (order) => decidePay(order, command))
    case "MarkShipped":
      return withOrder(state, (order) => decideShip(order, command))
    case "CancelOrder":
      return withOrder(state, (order) => decideCancel(order, command))
  }
}
