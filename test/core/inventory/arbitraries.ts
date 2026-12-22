import * as fc from "fast-check"
import type { Result } from "@pure-fp-backend/framework"
import { HoldId, OrderId, Quantity, Sku } from "../../../core/brand.ts"
import { decide } from "../../../core/inventory/decide.ts"
import { evolve } from "../../../core/inventory/evolve.ts"
import { emptyStock } from "../../../core/inventory/stock.ts"
import type { Command, InventoryEvent, StockItem } from "../../../core/inventory/types.ts"

/** Test-only: unwraps a constructor result for a literal known to be valid. */
export const valid = <E, A>(result: Result<E, A>): A => {
  if (!result.ok) throw new Error(`invalid test literal: ${JSON.stringify(result.error)}`)
  return result.value
}

export const sku = valid(Sku("sku-1"))
export const holdId = (value: string) => valid(HoldId(value))
export const orderId = (value: string) => valid(OrderId(value))
export const quantity = (value: number) => valid(Quantity(value))

// Tiny pools make holdId collisions, retries and reuse after settlement common.
const holdIds = fc.constantFrom("h1", "h2", "h3").map(holdId)
const orderIds = fc.constantFrom("o1", "o2").map(orderId)
// Zero is included so InvalidQuantity is exercised.
const quantities = fc.integer({ min: 0, max: 6 }).map(quantity)

const command: fc.Arbitrary<Command> = fc.oneof(
  { arbitrary: fc.record({ type: fc.constant("Restock" as const), quantity: quantities }), weight: 3 },
  { arbitrary: fc.record({ type: fc.constant("Reserve" as const), holdId: holdIds, orderId: orderIds, quantity: quantities }), weight: 3 },
  { arbitrary: fc.record({ type: fc.constant("Release" as const), holdId: holdIds }), weight: 2 },
  { arbitrary: fc.record({ type: fc.constant("Commit" as const), holdId: holdIds }), weight: 2 },
)

export const commandSequence = fc.array(command, { maxLength: 40 })

export type Step = {
  readonly command: Command
  readonly before: StockItem
  readonly result: ReturnType<typeof decide>
  readonly events: readonly InventoryEvent[]
  readonly after: StockItem
}

/** Folds `decide` then `evolve` over the commands; a rejected command leaves the state as it was. */
export const run = (commands: readonly Command[]): readonly Step[] =>
  commands.reduce<readonly Step[]>((steps, next) => {
    const before = steps.at(-1)?.after ?? emptyStock(sku)
    const result = decide(before, next)
    const events = result.ok ? result.value : []
    const after = events.reduce(evolve, before)
    return [...steps, { command: next, before, result, events, after }]
  }, [])
