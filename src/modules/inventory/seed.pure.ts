import { call, defineWorkflow, ok } from "@pure-fp-backend/framework"
import type { Quantity, Sku } from "../../shared/brand.pure.ts"
import { LoadStock } from "./requests.pure.ts"
import { handleStockCommand } from "./workflows.pure.ts"

export type StockSeed = { readonly sku: Sku; readonly quantity: Quantity }

/** Stocks a SKU that has never been stocked; a SKU already in the store is left as it is. */
export const seedItem = defineWorkflow({ name: "inventory.seed" }, function* ({ sku, quantity }: StockSeed) {
  const loaded = yield* call(LoadStock.make({ sku }))
  if (!loaded.ok) return loaded
  if (loaded.value.version > 0) return ok(loaded.value.item)
  return yield* handleStockCommand(sku, { type: "Restock", quantity })
})
