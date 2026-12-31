import * as fc from "fast-check"
import { decide } from "./decide.pure.ts"
import { evolve } from "./evolve.pure.ts"
import type { CancelReason, Command, Order, OrderEvent } from "./types.pure.ts"
import { chargeId, holdId, line, orderId, shipmentId } from "./orders.fixtures.ts"

// Tiny pools so that ids, skus and holds collide often: collisions are what exercise idempotency
// and conflict handling.
const orderIds = fc.constantFrom("o-1", "o-2").map(orderId)
const skus = fc.constantFrom("sku-a", "sku-b")
const prices = fc.constantFrom(0, 100, 250)
const makeLine = ([skuValue, quantityValue, price]: readonly [string, number, number]) =>
  line(skuValue, quantityValue, price)

const validLines = fc
  .uniqueArray(fc.tuple(skus, fc.integer({ min: 1, max: 3 }), prices), {
    selector: ([skuValue]) => skuValue,
    minLength: 1,
    maxLength: 2,
  })
  .map((tuples) => tuples.map(makeLine))

/** Includes empty orders, zero quantities, repeated skus and totals that overflow. */
const anyLines = fc
  .array(
    fc.tuple(
      skus,
      fc.integer({ min: 0, max: 3 }),
      fc.oneof({ weight: 3, arbitrary: prices }, { weight: 1, arbitrary: fc.constant(Number.MAX_SAFE_INTEGER) }),
    ),
    { maxLength: 3 },
  )
  .map((tuples) => tuples.map(makeLine))

const orderLines = fc.oneof({ weight: 5, arbitrary: validLines }, { weight: 2, arbitrary: anyLines })
const holds = fc.constantFrom("h-1", "h-2").map(holdId)
const holdIds = fc.tuple(holds, fc.array(holds, { maxLength: 1 })).map(([first, rest]) => [first, ...rest] as const)
const charges = fc.constantFrom("c-1", "c-2").map(chargeId)
const shipments = fc.constantFrom("s-1", "s-2").map(shipmentId)
const reasons = fc.constantFrom<CancelReason>("customer", "outOfStock", "paymentFailed", "paymentTimeout")

const placeOrder = fc.record({ type: fc.constant("PlaceOrder" as const), orderId: orderIds, lines: orderLines })
const markReserved = fc.record({
  type: fc.constant("MarkReserved" as const),
  holdIds,
})
const markPaid = fc.record({ type: fc.constant("MarkPaid" as const), chargeId: charges })
const markShipped = fc.record({ type: fc.constant("MarkShipped" as const), shipmentId: shipments })
const cancelOrder = fc.record({ type: fc.constant("CancelOrder" as const), reason: reasons })

/** Weighted towards the happy path so sequences regularly reach paid and shipped. */
export const commands: fc.Arbitrary<Command> = fc.oneof(
  { weight: 4, arbitrary: placeOrder },
  { weight: 4, arbitrary: markReserved },
  { weight: 4, arbitrary: markPaid },
  { weight: 4, arbitrary: markShipped },
  { weight: 2, arbitrary: cancelOrder },
)

export const commandSequences: fc.Arbitrary<readonly Command[]> = fc.array(commands, { maxLength: 25 })

export type Step = {
  readonly command: Command
  readonly before: Order | undefined
  readonly events: readonly OrderEvent[]
  readonly accepted: boolean
  readonly after: Order | undefined
}

/** Folds `decide` then `evolve` over the commands; a rejected command leaves the state as it was. */
export const run = (sequence: readonly Command[]): readonly Step[] =>
  sequence.reduce<readonly Step[]>((steps, command) => {
    const before = steps.at(-1)?.after
    const decision = decide(before, command)
    const events = decision.ok ? decision.value : []
    return [
      ...steps,
      { command, before, events, accepted: decision.ok, after: events.reduce<Order | undefined>(evolve, before) },
    ]
  }, [])
