import type { HoldId, OrderId, Quantity, Sku } from "../../shared/brand.pure.ts"

export type Hold = {
  readonly holdId: HoldId
  readonly orderId: OrderId
  readonly quantity: Quantity
}

export type Settled = {
  readonly holdId: HoldId
  readonly outcome: "released" | "committed"
}

/** The stock of one SKU. Units on hand minus the active holds are what can still be reserved. */
export type StockItem = {
  readonly sku: Sku
  readonly onHand: Quantity
  readonly holds: readonly Hold[]
  readonly settled: readonly Settled[]
}

export type Restock = { readonly type: "Restock"; readonly quantity: Quantity }
export type Reserve = {
  readonly type: "Reserve"
  readonly holdId: HoldId
  readonly orderId: OrderId
  readonly quantity: Quantity
}
export type Release = { readonly type: "Release"; readonly holdId: HoldId }
/** The order was paid: the held units leave the warehouse. */
export type Commit = { readonly type: "Commit"; readonly holdId: HoldId }

export type Command = Restock | Reserve | Release | Commit

export type InventoryEvent =
  | { readonly type: "Restocked"; readonly quantity: Quantity }
  | { readonly type: "Reserved"; readonly hold: Hold }
  | { readonly type: "Released"; readonly holdId: HoldId }
  | { readonly type: "Committed"; readonly holdId: HoldId; readonly quantity: Quantity }

export type InventoryError =
  | { readonly tag: "InvalidQuantity" }
  | { readonly tag: "InsufficientStock"; readonly available: number; readonly requested: Quantity }
  | { readonly tag: "ConflictingCommand"; readonly command: Command["type"] }
  | { readonly tag: "HoldAlreadyReleased"; readonly holdId: HoldId }
  | { readonly tag: "HoldAlreadyCommitted"; readonly holdId: HoldId }
  | { readonly tag: "HoldNotFound"; readonly holdId: HoldId }
  | { readonly tag: "QuantityOverflow" }
