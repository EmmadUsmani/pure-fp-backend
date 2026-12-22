import { describe, expect, it } from "vitest"
import { pgPaymentProvider } from "../../../adapters/pg/index.ts"
import type { Handler } from "../../../app/runtime/handler.ts"
import { CapturePayment } from "../../../core/payments/index.ts"
import type { PayloadOf } from "../../../core/workflow/index.ts"
import { captureSteps, contextOf, loadHistoryFixture } from "../../fixtures/history.ts"
import { chargeRows, useAppDatabase } from "./support.ts"

const database = useAppDatabase()

describe("double charge counterexample, on Postgres", () => {
  it("charges once when the capture step runs again after a crash before it was recorded", async () => {
    const capture = pgPaymentProvider(database)[CapturePayment.type] as Handler<PayloadOf<ReturnType<typeof CapturePayment.make>>, unknown, unknown>
    const [step] = captureSteps(loadHistoryFixture("double-charge"))
    if (step === undefined) throw new Error("fixture: the history has a capture step")
    const payload = step.request.payload as PayloadOf<ReturnType<typeof CapturePayment.make>>

    const crashed = await capture(payload, contextOf(step))
    const rerun = await capture(payload, contextOf(step))

    expect(rerun).toEqual(crashed)
    expect(await chargeRows(database)).toHaveLength(1)
  })
})
