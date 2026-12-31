import { seedItem, type StockSeed } from "../../modules/inventory/index.pure.ts"
import { runEphemeral, type Handlers } from "@pure-fp-backend/framework/runtime"

/** Stocks every seed that has no stock yet. Idempotent per SKU and quantity, so a restart adds nothing. */
export const seedStock = async (handlers: Handlers, seeds: readonly StockSeed[]): Promise<void> => {
  for (const seed of seeds) {
    const run = await runEphemeral(seedItem, seed, { handlers, workflowId: `seed:${seed.sku}:${seed.quantity}` })
    const failure = !run.ok ? run.error : run.output.ok ? undefined : run.output.error
    if (failure !== undefined) throw new Error(`seeding ${seed.sku} failed: ${JSON.stringify(failure)}`)
  }
}
