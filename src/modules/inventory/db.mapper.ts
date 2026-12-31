import { err, ok, type Result } from "@pure-fp-backend/framework"
import { HoldId, OrderId, Quantity, Sku } from "../../shared/brand.pure.ts"
import type { Hold, Settled, StockItem } from "./types.pure.ts"
import type { stockHolds, stockItems } from "./db.schema.ts"
import { asRowResult, type Check, type CorruptRow } from "../../shared/corruptRow.ts"
import { all, brandedNumber, brandedText } from "../../shared/validate.ts"

/** Fully populated rows: also usable wherever an insert is expected. */
export type StockItemRow = typeof stockItems.$inferSelect
export type StockHoldRow = typeof stockHolds.$inferSelect

/**
 * A settled hold keeps only its id and outcome in the domain, so its row carries these placeholders
 * for `order_id` and `quantity`; the adapter's upsert leaves the values already stored untouched.
 */
export const settledHoldDetails = { orderId: "", quantity: 0 } as const

export const stockToRows = (item: StockItem, version: number): { readonly item: StockItemRow; readonly holds: readonly StockHoldRow[] } => ({
  item: { sku: item.sku, onHand: item.onHand, version },
  holds: [
    ...item.holds.map(
      ({ holdId, orderId, quantity }): StockHoldRow => ({ sku: item.sku, holdId, orderId, quantity, state: "active" }),
    ),
    ...item.settled.map(
      ({ holdId, outcome }): StockHoldRow => ({ sku: item.sku, holdId, ...settledHoldDetails, state: outcome }),
    ),
  ],
})

type HoldOfRow = { readonly active: Hold } | { readonly settled: Settled }

const holdOfRow = (row: StockHoldRow): Check<HoldOfRow> => {
  const holdId = brandedText(HoldId, "holdId", row.holdId)
  if (!holdId.ok) return holdId
  switch (row.state) {
    case "active": {
      const orderId = brandedText(OrderId, "orderId", row.orderId)
      if (!orderId.ok) return orderId
      const quantity = brandedNumber(Quantity, "quantity", row.quantity)
      return quantity.ok ? ok({ active: { holdId: holdId.value, orderId: orderId.value, quantity: quantity.value } }) : quantity
    }
    case "released":
    case "committed":
      return ok({ settled: { holdId: holdId.value, outcome: row.state } })
    default:
      return err(`state: ${JSON.stringify(row.state)} is not one of active, released, committed`)
  }
}

const stockFromCheckedRows = (itemRow: StockItemRow, holdRows: readonly StockHoldRow[]): Check<StockItem> => {
  const sku = brandedText(Sku, "sku", itemRow.sku)
  if (!sku.ok) return sku
  const onHand = brandedNumber(Quantity, "onHand", itemRow.onHand)
  if (!onHand.ok) return onHand
  const foreign = holdRows.find((row) => row.sku !== itemRow.sku)
  if (foreign !== undefined) return err(`hold ${foreign.holdId} belongs to ${foreign.sku}, not ${itemRow.sku}`)
  const holds = all(holdRows.map(holdOfRow))
  if (!holds.ok) return holds
  return ok({
    sku: sku.value,
    onHand: onHand.value,
    holds: holds.value.flatMap((hold) => ("active" in hold ? [hold.active] : [])),
    settled: holds.value.flatMap((hold) => ("settled" in hold ? [hold.settled] : [])),
  })
}

/** Active holds become `holds`, released and committed ones `settled`, each list in the order of `holdRows`. */
export const stockFromRows = (itemRow: StockItemRow, holdRows: readonly StockHoldRow[]): Result<CorruptRow, StockItem> =>
  asRowResult("stock_items", itemRow.sku)(stockFromCheckedRows(itemRow, holdRows))
