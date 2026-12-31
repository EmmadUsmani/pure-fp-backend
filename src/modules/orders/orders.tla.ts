import type { Result } from "@pure-fp-backend/framework"
import { Cents, ChargeId, HoldId, OrderId, Quantity, ShipmentId, Sku } from "../../shared/brand.pure.ts"
import { decide } from "./decide.pure.ts"
import { evolve } from "./evolve.pure.ts"
import type { CancelReason, Command, NonEmptyArray, Order, OrderLine } from "./types.pure.ts"

type LineSet = "oneLine" | "twoLines" | "zeroQuantity" | "duplicateSku" | "empty"
type HoldSet = "h1" | "h2" | "both"

let order: Order | undefined = undefined
let wasReserved = false
/** Turns false once an accepted command, issued a second time, would emit events. */
let replayIsSilent = true

/** The pools are literals that satisfy the brand constructors, so the cast never hides a failure. */
const unwrap = <A>(result: Result<unknown, A>): A => (result as { readonly value: A }).value

const line = (sku: string, quantity: number, unitPriceCents: number): OrderLine => ({
  sku: unwrap(Sku(sku)),
  quantity: unwrap(Quantity(quantity)),
  unitPriceCents: unwrap(Cents(unitPriceCents)),
})

const linesFor = (lineSet: LineSet): readonly OrderLine[] => {
  switch (lineSet) {
    case "oneLine":
      return [line("a", 2, 500)]
    case "twoLines":
      return [line("a", 1, 500), line("b", 3, 250)]
    case "zeroQuantity":
      return [line("a", 0, 500)]
    case "duplicateSku":
      return [line("a", 1, 500), line("a", 2, 500)]
    case "empty":
      return []
  }
}

const holdId = (id: string): HoldId => unwrap(HoldId(id))

const holdsFor = (holdSet: HoldSet): NonEmptyArray<HoldId> => {
  switch (holdSet) {
    case "h1":
      return [holdId("h1")]
    case "h2":
      return [holdId("h2")]
    case "both":
      return [holdId("h1"), holdId("h2")]
  }
}

/** Runs the real `decide` then `evolve`; a rejected command leaves the state untouched. */
const handle = (command: Command): void => {
  const decision = decide(order, command)
  if (!decision.ok) return
  const next = decision.value.reduce(evolve, order)
  const replay = decide(next, command)
  replayIsSilent = replayIsSilent && replay.ok && replay.value.length === 0
  order = next
  wasReserved = wasReserved || next?.status === "reserved"
}

export const place = (orderId: "o1" | "o2", lineSet: LineSet) => {
  handle({ type: "PlaceOrder", orderId: unwrap(OrderId(orderId)), lines: linesFor(lineSet) })
}

export const reserve = (holdSet: HoldSet) => {
  handle({ type: "MarkReserved", holdIds: holdsFor(holdSet) })
}

export const pay = (chargeId: "c1" | "c2") => {
  handle({ type: "MarkPaid", chargeId: unwrap(ChargeId(chargeId)) })
}

export const ship = (shipmentId: "s1" | "s2") => {
  handle({ type: "MarkShipped", shipmentId: unwrap(ShipmentId(shipmentId)) })
}

export const cancel = (reason: CancelReason) => {
  handle({ type: "CancelOrder", reason })
}

export const paidOrShippedHasCharge = () =>
  order === undefined ||
  ((order.status !== "paid" && order.status !== "shipped") || order.chargeId !== undefined) &&
    (order.status !== "shipped" || order.shipmentId !== undefined)

export const totalMatchesLines = () =>
  order === undefined ||
  (order.lines.length > 0 &&
    order.totalCents === order.lines.reduce((sum, item) => sum + item.quantity * item.unitPriceCents, 0))

export const reservedHasHolds = () =>
  order === undefined ||
  !(order.status === "reserved" || order.status === "paid" || order.status === "shipped") ||
  order.holdIds.length > 0

export const cancelledKeepsHolds = () =>
  order === undefined ||
  order.status !== "cancelled" ||
  (order.holdIds.length === 0) === (order.cancelledFrom === "pending")

export const paidOnlyAfterReserved = () =>
  order === undefined || !(order.status === "paid" || order.status === "shipped") || wasReserved

export const acceptedCommandIsIdempotent = () => replayIsSilent

const rank = (status: Order["status"] | undefined): number => {
  switch (status) {
    case undefined:
      return 0
    case "pending":
      return 1
    case "reserved":
      return 2
    case "paid":
      return 3
    case "shipped":
      return 4
    case "cancelled":
      return 5
  }
}

/** @always */
export const terminalStatusIsFinal = (before: { order: Order | undefined }) =>
  (before.order?.status !== "cancelled" && before.order?.status !== "shipped") ||
  order?.status === before.order.status

/** @always */
export const statusOnlyMovesForward = (before: { order: Order | undefined }) => {
  const from = before.order?.status
  const to = order?.status
  if (to === "cancelled") return from === "pending" || from === "reserved"
  return rank(to) === rank(from) || (from !== "cancelled" && rank(to) === rank(from) + 1)
}
