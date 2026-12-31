import { err, ok, type Result } from "@pure-fp-backend/framework"
import { ChargeId, Cents, HoldId, OrderId, Quantity, ShipmentId, Sku } from "../../shared/brand.pure.ts"
import type { CancelledOrder, CancelReason, Order, OrderLine } from "./types.pure.ts"
import type { orders } from "./db.schema.ts"
import { asRowResult, type Check, type CorruptRow } from "../../shared/corruptRow.ts"
import { all, brandedNumber, brandedText, isRecord, oneOf } from "../../shared/validate.ts"

/** A fully populated row: also usable wherever an insert is expected. */
export type OrderRow = typeof orders.$inferSelect

export const orderToRow = (order: Order, version: number): OrderRow => {
  const row: OrderRow = {
    id: order.id,
    status: order.status,
    lines: order.lines,
    totalCents: order.totalCents,
    holdIds: [],
    chargeId: null,
    shipmentId: null,
    cancelReason: null,
    cancelledFrom: null,
    version,
  }
  switch (order.status) {
    case "pending":
      return row
    case "reserved":
      return { ...row, holdIds: [...order.holdIds] }
    case "paid":
      return { ...row, holdIds: [...order.holdIds], chargeId: order.chargeId }
    case "shipped":
      return { ...row, holdIds: [...order.holdIds], chargeId: order.chargeId, shipmentId: order.shipmentId }
    case "cancelled":
      return { ...row, holdIds: [...order.holdIds], cancelReason: order.reason, cancelledFrom: order.cancelledFrom }
  }
}

type OrderBase = Pick<Order, "id" | "lines" | "totalCents">
type StatusColumn = Exclude<keyof OrderRow, "id" | "status" | "lines" | "totalCents" | "version">

const isSet = (row: OrderRow, column: StatusColumn): boolean =>
  column === "holdIds" ? row.holdIds.length > 0 : row[column] !== null

/** Columns that belong to other statuses must be empty: a leftover value means the row was written inconsistently. */
const unset = (row: OrderRow, columns: readonly StatusColumn[]): Check<undefined> => {
  const stray = columns.filter((column) => isSet(row, column))
  return stray.length === 0 ? ok(undefined) : err(`${stray.join(", ")} must be empty for status ${row.status}`)
}

const holdIdsOf = (row: OrderRow): Check<readonly HoldId[]> =>
  all(row.holdIds.map((holdId) => brandedText(HoldId, "holdIds", holdId)))

/** Holds exist from `reserved` on; an empty list would mean the reservation never happened. */
const heldIdsOf = (row: OrderRow): Check<readonly HoldId[]> => {
  const holdIds = holdIdsOf(row)
  return holdIds.ok && holdIds.value.length === 0 ? err(`holdIds must not be empty for status ${row.status}`) : holdIds
}

const cancelReasons: Readonly<Record<CancelReason, true>> = {
  customer: true,
  outOfStock: true,
  paymentFailed: true,
  paymentTimeout: true,
}
const cancelledFrom: Readonly<Record<CancelledOrder["cancelledFrom"], true>> = { pending: true, reserved: true }

/** One builder per status; the mapped type makes a new `Order` status a compile error here. */
const builders: { readonly [S in Order["status"]]: (base: OrderBase, row: OrderRow) => Check<Extract<Order, { status: S }>> } = {
  pending: (base, row) => {
    const clean = unset(row, ["holdIds", "chargeId", "shipmentId", "cancelReason", "cancelledFrom"])
    return clean.ok ? ok({ ...base, status: "pending" }) : clean
  },
  reserved: (base, row) => {
    const clean = unset(row, ["chargeId", "shipmentId", "cancelReason", "cancelledFrom"])
    if (!clean.ok) return clean
    const holdIds = heldIdsOf(row)
    return holdIds.ok ? ok({ ...base, status: "reserved", holdIds: holdIds.value }) : holdIds
  },
  paid: (base, row) => {
    const clean = unset(row, ["shipmentId", "cancelReason", "cancelledFrom"])
    if (!clean.ok) return clean
    const holdIds = heldIdsOf(row)
    if (!holdIds.ok) return holdIds
    const chargeId = brandedText(ChargeId, "chargeId", row.chargeId)
    return chargeId.ok ? ok({ ...base, status: "paid", holdIds: holdIds.value, chargeId: chargeId.value }) : chargeId
  },
  shipped: (base, row) => {
    const clean = unset(row, ["cancelReason", "cancelledFrom"])
    if (!clean.ok) return clean
    const holdIds = heldIdsOf(row)
    if (!holdIds.ok) return holdIds
    const chargeId = brandedText(ChargeId, "chargeId", row.chargeId)
    if (!chargeId.ok) return chargeId
    const shipmentId = brandedText(ShipmentId, "shipmentId", row.shipmentId)
    return shipmentId.ok
      ? ok({ ...base, status: "shipped", holdIds: holdIds.value, chargeId: chargeId.value, shipmentId: shipmentId.value })
      : shipmentId
  },
  cancelled: (base, row) => {
    const clean = unset(row, ["chargeId", "shipmentId"])
    if (!clean.ok) return clean
    const reason = oneOf(cancelReasons, "cancelReason", row.cancelReason)
    if (!reason.ok) return reason
    const from = oneOf(cancelledFrom, "cancelledFrom", row.cancelledFrom)
    if (!from.ok) return from
    const holdIds = holdIdsOf(row)
    if (!holdIds.ok) return holdIds
    // `cancel` keeps the holds only for an order cancelled from `reserved`.
    return (holdIds.value.length > 0) === (from.value === "reserved")
      ? ok({ ...base, status: "cancelled", reason: reason.value, cancelledFrom: from.value, holdIds: holdIds.value })
      : err(`holdIds ${JSON.stringify(row.holdIds)} do not match cancelledFrom ${from.value}`)
  },
}

const isStatus = (status: string): status is Order["status"] => Object.hasOwn(builders, status)

const lineFromJson = (value: unknown, index: number): Check<OrderLine> => {
  const at = `lines[${index}]`
  if (!isRecord(value)) return err(`${at}: expected an object`)
  const sku = brandedText(Sku, `${at}.sku`, value.sku)
  if (!sku.ok) return sku
  const quantity = brandedNumber(Quantity, `${at}.quantity`, value.quantity)
  if (!quantity.ok) return quantity
  if (quantity.value === 0) return err(`${at}.quantity: an order line holds at least one unit`)
  const unitPriceCents = brandedNumber(Cents, `${at}.unitPriceCents`, value.unitPriceCents)
  return unitPriceCents.ok ? ok({ sku: sku.value, quantity: quantity.value, unitPriceCents: unitPriceCents.value }) : unitPriceCents
}

const linesFromJson = (value: unknown): Check<readonly OrderLine[]> => {
  if (!Array.isArray(value)) return err("lines: expected an array")
  if (value.length === 0) return err("lines: an order has at least one line")
  return all((value as readonly unknown[]).map(lineFromJson))
}

const baseFromRow = (row: OrderRow): Check<OrderBase> => {
  const id = brandedText(OrderId, "id", row.id)
  if (!id.ok) return id
  const lines = linesFromJson(row.lines)
  if (!lines.ok) return lines
  const totalCents = brandedNumber(Cents, "totalCents", row.totalCents)
  return totalCents.ok ? ok({ id: id.value, lines: lines.value, totalCents: totalCents.value }) : totalCents
}

const orderFromCheckedRow = (row: OrderRow): Check<Order> => {
  if (!isStatus(row.status)) return err(`status: ${JSON.stringify(row.status)} is not one of ${Object.keys(builders).join(", ")}`)
  const base = baseFromRow(row)
  if (!base.ok) return base
  const build = builders[row.status] as (base: OrderBase, row: OrderRow) => Check<Order>
  return build(base.value, row)
}

/** Validates every column through the domain constructors; a row that is not a valid order is a `CorruptRow`. */
export const orderFromRow = (row: OrderRow): Result<CorruptRow, Order> => asRowResult("orders", row.id)(orderFromCheckedRow(row))
