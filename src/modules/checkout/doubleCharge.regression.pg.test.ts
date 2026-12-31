import type { PayloadOf } from "@pure-fp-backend/framework"
import { describe, expect, it } from "vitest"
import { pgPaymentProvider } from "../payments/index.ts"
import type { Handler } from "@pure-fp-backend/framework/runtime"
import { CapturePayment } from "../payments/index.pure.ts"
import { captureSteps, contextOf, loadHistoryFixture } from "../../app/history.fixtures.ts"
import { chargeRows, useAppDatabase } from "../../app/testkit/appDatabase.fixtures.ts"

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
