import { describe, expect, expectTypeOf, it } from "vitest"
import { err, ok, type Result } from "../../../src/core/result.ts"
import { call, defineRequest, defineWorkflow, drive, stepKey, type Outcome, type Unavailable } from "../../../src/core/workflow/index.ts"

type OutOfStock = { readonly tag: "OutOfStock" }
const Reserve = defineRequest<{ readonly sku: string; readonly quantity: number }, OutOfStock, { readonly holdId: string }>()(
  "Reserve",
)
const Charge = defineRequest<{ readonly cents: number }, never, { readonly chargeId: string }>()("Charge")

const checkout = defineWorkflow({ name: "checkout" }, function* (input: { readonly sku: string }) {
  const hold = yield* call(Reserve.make({ sku: input.sku, quantity: 1 }))
  if (!hold.ok) return "cancelled" as const
  const charge = yield* call(Charge.make({ cents: 500 }))
  return charge.ok ? ("paid" as const) : ("cancelled" as const)
})

describe("workflow API", () => {
  it("builds plain, serialisable requests", () => {
    const request = Reserve.make({ sku: "a", quantity: 1 })
    expect(request).toEqual({ type: "Reserve", payload: { sku: "a", quantity: 1 } })
    expect(JSON.parse(JSON.stringify(request))).toEqual(request)
  })

  it("types each outcome from its request definition", () => {
    expectTypeOf<Outcome<ReturnType<typeof Reserve.make>>>().toEqualTypeOf<
      Result<OutOfStock | Unavailable, { readonly holdId: string }>
    >()
  })

  it("defaults to an ephemeral workflow at version 1", () => {
    expect(checkout).toMatchObject({ name: "checkout", version: 1, durability: "ephemeral" })
  })

  it("drives a workflow against pure answers and records the history", () => {
    const { output, history } = drive(checkout, { sku: "a" }, (request) =>
      request.type === "Reserve" ? ok({ holdId: "h1" }) : ok({ chargeId: "c1" }),
    )
    expect(output).toBe("paid")
    expect(history.map((entry) => [entry.path, entry.request.type])).toEqual([
      ["0", "Reserve"],
      ["1", "Charge"],
    ])
  })

  it("lets the workflow branch on a failed outcome", () => {
    const { output, history } = drive(checkout, { sku: "a" }, () => err({ tag: "OutOfStock" }))
    expect(output).toBe("cancelled")
    expect(history).toHaveLength(1)
  })

  it("derives a stable idempotency key per step", () => {
    expect(stepKey("wf-123", "2")).toBe("wf-123/2")
  })
})
