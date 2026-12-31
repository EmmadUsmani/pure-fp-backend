import type { HoldId, Quantity, Sku } from "../../shared/brand.pure.ts"
import type { Hold, Settled, StockItem } from "./types.pure.ts"

export const emptyStock = (sku: Sku): StockItem => ({
  sku,
  onHand: 0 as Quantity,
  holds: [],
  settled: [],
})

/** Units that can still be reserved: physical stock minus everything held. */
export const available = (item: StockItem): number =>
  item.holds.reduce((remaining, hold) => remaining - hold.quantity, item.onHand as number)

export const findHold = (item: StockItem, holdId: HoldId): Hold | undefined =>
  item.holds.find((hold) => hold.holdId === holdId)

export const findSettled = (item: StockItem, holdId: HoldId): Settled | undefined =>
  item.settled.find((entry) => entry.holdId === holdId)
