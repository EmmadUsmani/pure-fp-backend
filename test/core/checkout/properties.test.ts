import * as fc from "fast-check"
import { describe, expect, it } from "vitest"
import { checkout } from "../../../core/checkout/index.ts"
import { place } from "../../../core/orders/index.ts"
import { drive, replay } from "../../../core/workflow/index.ts"
import { cancelledFromReserved, cents, line, o1, sku } from "../orders/fixtures.ts"
import { authorized, makeWorld, type AwaitScript, type Blip } from "./world.ts"

const awaitedScripts: fc.Arbitrary<AwaitScript> = fc.oneof(
  { arbitrary: fc.constant(authorized()), weight: 4 },
  fc.constant<AwaitScript>({ signal: "payment.authorized", payload: { authorizationId: 7 } }),
  fc.constant<AwaitScript>({ signal: "order.cancelled" }),
  fc.constant<AwaitScript>("timeout"),
)

const scenario = fc.record({
  onHandA: fc.integer({ min: 0, max: 4 }),
  onHandB: fc.integer({ min: 0, max: 4 }),
  quantityA: fc.integer({ min: 1, max: 3 }),
  quantityB: fc.integer({ min: 1, max: 3 }),
  awaited: awaitedScripts,
  capture: fc.constantFrom("ok", "ok", "declined", "unavailable", "unavailableCharged"),
  /** Another actor cancels the order right after the capture, so marking it paid fails for good. */
  cancelledMeanwhile: fc.boolean(),
  blips: fc.array(fc.tuple(fc.integer({ min: 0, max: 60 }), fc.constantFrom<Blip>("notApplied", "applied")), { maxLength: 8 }),
})

describe("checkout properties", () => {
  it("always terminates, charges at most once and ends paid-and-committed or cancelled-and-clean", async () => {
    await fc.assert(
      fc.property(scenario, (input) => {
        const lines = [line("sku-a", input.quantityA, 100), line("sku-b", input.quantityB, 250)]
        const total = cents(input.quantityA * 100 + input.quantityB * 250)
        const world = makeWorld({
          orders: [place(o1, lines, total)],
          stock: [
            { sku: sku("sku-a"), onHand: input.onHandA },
            { sku: sku("sku-b"), onHand: input.onHandB },
          ],
          awaited: input.awaited,
          capture: input.capture,
          blips: new Map(input.blips),
          onCapture: (current) => {
            if (input.cancelledMeanwhile) current.putOrder(cancelledFromReserved)
          },
        })

        const { output, history } = drive(checkout, { orderId: o1 }, world.respond)

        const refunded = new Set(world.refunds)
        expect(world.charges.length).toBeLessThanOrEqual(1)
        expect(replay(checkout, { orderId: o1 }, history)).toEqual({ tag: "done", output })

        const order = world.order(o1)
        if (output.ok) {
          expect(order).toMatchObject({ status: "paid", chargeId: output.value.chargeId })
          expect(world.charges).toHaveLength(1)
          expect(refunded.size).toBe(0)
          expect(world.activeHolds()).toEqual([])
          const commits = ["sku-a", "sku-b"].map((skuValue) => world.stockItem(skuValue)?.settled)
          expect(commits).toEqual([
            [{ holdId: "o-1:sku-a", outcome: "committed" }],
            [{ holdId: "o-1:sku-b", outcome: "committed" }],
          ])
        } else {
          expect(order?.status).toBe("cancelled")
          expect(world.activeHolds()).toEqual([])
          expect(world.charges.length - refunded.size).toBe(0)
        }
      }),
    )
  })
})
