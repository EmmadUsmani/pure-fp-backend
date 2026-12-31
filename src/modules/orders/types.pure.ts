import type { Cents, ChargeId, HoldId, OrderId, Quantity, ShipmentId, Sku } from "../../shared/brand.pure.ts"
import type { NonEmptyArray } from "../../shared/collections.pure.ts"

export type { NonEmptyArray }

export type OrderLine = {
  readonly sku: Sku
  /** Greater than zero in a valid order; `Quantity` itself also admits zero. */
  readonly quantity: Quantity
  readonly unitPriceCents: Cents
}

type OrderBase = {
  readonly id: OrderId
  /** Non-empty in a valid order. */
  readonly lines: readonly OrderLine[]
  readonly totalCents: Cents
}

export type PendingOrder = OrderBase & { readonly status: "pending" }

export type ReservedOrder = OrderBase & {
  readonly status: "reserved"
  readonly holdIds: readonly HoldId[]
}

export type PaidOrder = OrderBase & {
  readonly status: "paid"
  readonly holdIds: readonly HoldId[]
  readonly chargeId: ChargeId
}

export type ShippedOrder = OrderBase & {
  readonly status: "shipped"
  readonly holdIds: readonly HoldId[]
  readonly chargeId: ChargeId
  readonly shipmentId: ShipmentId
}

export type CancelReason = "customer" | "outOfStock" | "paymentFailed" | "paymentTimeout"

export type CancelledOrder = OrderBase & {
  readonly status: "cancelled"
  readonly reason: CancelReason
  readonly cancelledFrom: "pending" | "reserved"
  /** Holds taken before cancelling (empty when cancelled from pending), so compensation can release them. */
  readonly holdIds: readonly HoldId[]
}

export type Order = PendingOrder | ReservedOrder | PaidOrder | ShippedOrder | CancelledOrder

export type PlaceOrder = {
  readonly type: "PlaceOrder"
  readonly orderId: OrderId
  readonly lines: readonly OrderLine[]
}
export type MarkReserved = { readonly type: "MarkReserved"; readonly holdIds: NonEmptyArray<HoldId> }
export type MarkPaid = { readonly type: "MarkPaid"; readonly chargeId: ChargeId }
export type MarkShipped = { readonly type: "MarkShipped"; readonly shipmentId: ShipmentId }
export type CancelOrder = { readonly type: "CancelOrder"; readonly reason: CancelReason }

export type Command = PlaceOrder | MarkReserved | MarkPaid | MarkShipped | CancelOrder

export type OrderPlaced = {
  readonly type: "OrderPlaced"
  readonly orderId: OrderId
  readonly lines: readonly OrderLine[]
  readonly totalCents: Cents
}
export type OrderReserved = { readonly type: "OrderReserved"; readonly holdIds: NonEmptyArray<HoldId> }
export type OrderPaid = { readonly type: "OrderPaid"; readonly chargeId: ChargeId }
export type OrderShipped = { readonly type: "OrderShipped"; readonly shipmentId: ShipmentId }
export type OrderCancelled = { readonly type: "OrderCancelled"; readonly reason: CancelReason }

export type OrderEvent = OrderPlaced | OrderReserved | OrderPaid | OrderShipped | OrderCancelled

export type InvalidLineReason = "zeroQuantity" | "duplicateSku"

export type InvalidLine = {
  readonly tag: "InvalidLine"
  readonly index: number
  readonly reason: InvalidLineReason
}

export type OrderError =
  | { readonly tag: "OrderAlreadyExists" }
  | { readonly tag: "OrderNotFound" }
  | { readonly tag: "InvalidTransition"; readonly from: Order["status"]; readonly command: Command["type"] }
  | { readonly tag: "EmptyOrder" }
  | InvalidLine
  | { readonly tag: "TotalOverflow" }
  | { readonly tag: "ConflictingCommand"; readonly command: Command["type"] }
