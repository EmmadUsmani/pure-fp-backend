import { describe, expect, it } from "vitest"
import { memoryPaymentProvider } from "../../../adapters/memory/index.ts"
import type { Handler } from "../../../app/runtime/handler.ts"
import { OrderId } from "../../../core/brand.ts"
import { checkout } from "../../../core/checkout/index.ts"
import { CapturePayment } from "../../../core/payments/index.ts"
import { replay, type PayloadOf } from "../../../core/workflow/index.ts"
import { captureSteps, contextOf, loadHistoryFixture } from "../../fixtures/history.ts"

/**
 * Counterexample found by `models/checkout.tla.ts` (docs/planted-bug.md): the provider charged, the process died
 * before the history recorded the capture, and the step ran again. The fixture is the checkout's history at that
 * point; its capture step is delivered to the provider twice, as a crash and a re-run would.
 */
const history = loadHistoryFixture("double-charge")
const orderId = OrderId("o1")

describe("double charge counterexample", () => {
  it("is a genuine checkout history: replaying it asks for the step after the capture", () => {
    if (!orderId.ok) throw new Error("fixture: o1 is a valid order id")
    expect(replay(checkout, { orderId: orderId.value }, history)).toMatchObject({ tag: "next", path: "8" })
  })

  it("charges once when the capture step runs again after a crash before it was recorded", async () => {
    const provider = memoryPaymentProvider({ approveUnknown: true })
    const capture = provider.handlers[CapturePayment.type] as Handler<PayloadOf<ReturnType<typeof CapturePayment.make>>, unknown, unknown>
    const [step] = captureSteps(history)
    if (step === undefined) throw new Error("fixture: the history has a capture step")
    const payload = step.request.payload as PayloadOf<ReturnType<typeof CapturePayment.make>>

    const crashed = await capture(payload, contextOf(step))
    const rerun = await capture(payload, contextOf(step))

    expect(rerun).toEqual(crashed)
    expect(provider.charges()).toHaveLength(1)
  })
})
