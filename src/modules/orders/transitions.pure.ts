import type { Cents, ChargeId, HoldId, OrderId, ShipmentId } from "../../shared/brand.pure.ts"
import type {
  CancelledOrder,
  CancelReason,
  OrderLine,
  PaidOrder,
  PendingOrder,
  ReservedOrder,
  ShippedOrder,
} from "./types.pure.ts"

export const place = (id: OrderId, lines: readonly OrderLine[], totalCents: Cents): PendingOrder => ({
  id,
  lines,
  totalCents,
  status: "pending",
})

export const reserve = (order: PendingOrder, holdIds: readonly HoldId[]): ReservedOrder => ({
  ...order,
  status: "reserved",
  holdIds,
})

export const pay = (order: ReservedOrder, chargeId: ChargeId): PaidOrder => ({
  ...order,
  status: "paid",
  chargeId,
})

export const ship = (order: PaidOrder, shipmentId: ShipmentId): ShippedOrder => ({
  ...order,
  status: "shipped",
  shipmentId,
})

export const cancel = (order: PendingOrder | ReservedOrder, reason: CancelReason): CancelledOrder => ({
  id: order.id,
  lines: order.lines,
  totalCents: order.totalCents,
  status: "cancelled",
  reason,
  cancelledFrom: order.status,
  holdIds: order.status === "reserved" ? order.holdIds : [],
})
