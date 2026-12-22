import { handleStockCommand, LoadStock } from "../../core/inventory/index.ts"
import { ok } from "../../core/result.ts"
import { call, defineWorkflow } from "../../core/workflow/index.ts"
import { runEphemeral, type Handlers } from "../runtime/index.ts"
import type { StockSeed } from "./config.ts"

/** Stocks a SKU that has never been stocked; a SKU already in the store is left as it is. */
const seedItem = defineWorkflow({ name: "inventory.seed" }, function* ({ sku, quantity }: StockSeed) {
  const loaded = yield* call(LoadStock.make({ sku }))
  if (!loaded.ok) return loaded
  if (loaded.value.version > 0) return ok(loaded.value.item)
  return yield* handleStockCommand(sku, { type: "Restock", quantity })
})

/** Stocks every seed that has no stock yet. Idempotent per SKU and quantity, so a restart adds nothing. */
export const seedStock = async (handlers: Handlers, seeds: readonly StockSeed[]): Promise<void> => {
  for (const seed of seeds) {
    const run = await runEphemeral(seedItem, seed, { handlers, workflowId: `seed:${seed.sku}:${seed.quantity}` })
    const failure = !run.ok ? run.error : run.output.ok ? undefined : run.output.error
    if (failure !== undefined) throw new Error(`seeding ${seed.sku} failed: ${JSON.stringify(failure)}`)
  }
}
