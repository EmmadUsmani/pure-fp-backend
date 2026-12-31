import { describe, expect, it } from "vitest"
import { replayCommand } from "@pure-fp-backend/framework/cli"
import { checkout } from "../../modules/checkout/index.pure.ts"
import { checkoutId, indexOfRequest, parsed, seededContext } from "./cli.fixtures.ts"

const declined = { ok: false, error: { tag: "PaymentDeclined" } }
const text = { json: false }
const json = { json: true }

const nextOf = (report: Record<string, unknown>) => report.position as { tag: string; path?: string; request?: { type: string } }

describe("workflow:replay --until", () => {
  it.each([
    [0, "orders/Load"],
    [4, "orders/Save"],
    [6, "framework/AwaitAny"],
    [7, "payments/Capture"],
    [11, "framework/All"],
  ])("with %i entries the workflow would next yield %s", async (step, type) => {
    const { context, text: output } = await seededContext()
    expect(await replayCommand(context, checkoutId, { kind: "until", step }, json)).toBe(0)
    const report = parsed(output())
    expect(nextOf(report)).toMatchObject({ tag: "next", path: String(step), request: { type } })
    expect(report.used).toHaveLength(step)
    expect(report.historyLength).toBe(12)
  })

  it("replaying every entry lands on the recorded output", async () => {
    const { context, text: output } = await seededContext()
    await replayCommand(context, checkoutId, { kind: "until", step: 12 }, json)
    expect(parsed(output()).position).toEqual({ tag: "done", output: { ok: true, value: { orderId: "o-1", chargeId: "charge-1" } } })
  })

  it("prints the entries used and the request the workflow would issue next", async () => {
    const { context, text: output } = await seededContext()
    expect(await replayCommand(context, checkoutId, { kind: "until", step: 7 }, text)).toBe(0)
    const lines = output().split("\n")
    expect(lines[0]).toBe("checkout (checkout-o-1) run 1: replayed the first 7 of 12 history entries")
    expect(lines.filter((line) => /^\d+\s+\d+\s+\S+\//.test(line))).toHaveLength(7)
    expect(lines.at(-1)).toMatch(/^position: next payments\/Capture \{"orderId":"o-1","authorizationId":"auth-1".*\(step 7\)$/)
  })

  it("replaying nothing yields the first request", async () => {
    const { context, text: output } = await seededContext()
    await replayCommand(context, checkoutId, { kind: "until", step: 0 }, text)
    expect(output()).toContain(`position: next orders/Load {"orderId":"o-1"} (step 0)`)
  })

  it("rejects a step beyond the history, exit 1", async () => {
    const { context, text: output } = await seededContext()
    expect(await replayCommand(context, checkoutId, { kind: "until", step: 13 }, text)).toBe(1)
    expect(output()).toBe(`error: "checkout-o-1" has 12 history entries, so --until 13 is out of range (0 to 12)`)
  })
})

describe("workflow:replay --what-if", () => {
  it("shows a declined capture sending the order down the cancellation path", async () => {
    const { context, store, text: output } = await seededContext()
    const capture = await indexOfRequest(store, checkoutId, "payments/Capture")
    expect(await replayCommand(context, checkoutId, { kind: "whatIf", step: capture, result: declined }, json)).toBe(0)
    const report = parsed(output())

    expect(report).toMatchObject({ step: 7, request: { type: "payments/Capture" }, whatIfResult: declined, recordedResult: { ok: true } })
    expect(report.next).toMatchObject({ tag: "next", path: "8", request: { type: "orders/Load" } })
    expect(report.sameNext).toBe(true)
    expect(report.laterAnswersHold).toMatchObject({
      tag: "nonDeterminism",
      path: "9",
      recorded: { type: "orders/Save", payload: { order: { status: "paid" } } },
      yielded: { type: "orders/Save", payload: { order: { status: "cancelled", reason: "paymentFailed" } } },
    })
    expect(report.requestDifferences).toContain(`payload.order.status: "paid" -> "cancelled"`)
    expect(report.requestDifferences).toContain(`payload.order.reason: undefined -> "paymentFailed"`)
  })

  it("prints how the run diverges from the recorded one", async () => {
    const { context, text: output } = await seededContext()
    expect(await replayCommand(context, checkoutId, { kind: "whatIf", step: 7, result: declined }, text)).toBe(0)
    const lines = output().split("\n")
    expect(lines[0]).toBe(`checkout (checkout-o-1) run 1: what if step 7 (payments/Capture) had been answered err {"tag":"PaymentDeclined"}`)
    expect(lines[1]).toBe(`  (recorded: ok {"chargeId":"charge-1"})`)
    expect(output()).toContain(`after that answer: next orders/Load {"orderId":"o-1"} (step 8)`)
    expect(output()).toContain("diverges at step 9: would yield orders/Save with a different payload")
    expect(output()).toContain(`payload.order.status: "paid" -> "cancelled"`)
  })

  it("reports the recorded request when the answer changes what is asked right away", async () => {
    const { context, text: output } = await seededContext()
    // An authorization payload without an id is cancelled as paymentFailed instead of captured.
    const invalid = { ok: true, value: { signal: "payment.authorized", payload: {} } }
    await replayCommand(context, checkoutId, { kind: "whatIf", step: 6, result: invalid }, json)
    const report = parsed(output())
    expect(report.sameNext).toBe(false)
    expect(report.next).toMatchObject({ tag: "next", path: "7", request: { type: "orders/Load" } })
    expect(report.recordedNext).toMatchObject({ tag: "next", path: "7", request: { type: "payments/Capture" } })
    expect(report.laterAnswersHold).toMatchObject({ tag: "nonDeterminism", path: "7" })
  })

  it("an answer equal to the recorded one changes nothing and the run still finishes with its output", async () => {
    const { context, text: output } = await seededContext()
    await replayCommand(context, checkoutId, { kind: "whatIf", step: 7, result: { ok: true, value: { chargeId: "charge-1" } } }, json)
    const report = parsed(output())
    expect(report.sameNext).toBe(true)
    expect(report.laterAnswersHold).toEqual({ tag: "done", output: { ok: true, value: { orderId: "o-1", chargeId: "charge-1" } } })
    expect(report.requestDifferences).toEqual([])
  })

  it("reports an answer the workflow cannot digest as a failed replay instead of crashing", async () => {
    const { context, text: output } = await seededContext()
    expect(await replayCommand(context, checkoutId, { kind: "whatIf", step: 11, result: null }, json)).toBe(0)
    expect(parsed(output()).laterAnswersHold).toMatchObject({ tag: "replayFailed" })
  })

  it("rejects a step with no history entry, exit 1", async () => {
    const { context, text: output } = await seededContext()
    expect(await replayCommand(context, checkoutId, { kind: "whatIf", step: 12, result: null }, text)).toBe(1)
    expect(output()).toBe(`error: "checkout-o-1" has 12 history entries, so there is no step 12 to change`)
  })
})

describe("workflow:replay, shared failures", () => {
  it.each([
    [{ kind: "until", step: 1 } as const],
    [{ kind: "whatIf", step: 1, result: null } as const],
  ])("an unknown id exits 1 (%j)", async (mode) => {
    const { context, text: output } = await seededContext()
    expect(await replayCommand(context, "nope", mode, text)).toBe(1)
    expect(output()).toBe(`error: no workflow instance with id "nope"`)
  })

  it("an unregistered workflow cannot be replayed, exit 1", async () => {
    const { context, text: output } = await seededContext({ workflows: [] })
    expect(await replayCommand(context, checkoutId, { kind: "until", step: 1 }, text)).toBe(1)
    expect(output()).toBe(`error: cannot replay "checkout-o-1": workflow "checkout" is not registered`)
  })

  it("an unregistered version cannot be replayed either, and --json reports it as an error object", async () => {
    const { context, text: output } = await seededContext({ workflows: [{ ...checkout, version: 2 }] })
    expect(await replayCommand(context, checkoutId, { kind: "until", step: 1 }, json)).toBe(1)
    expect(parsed(output())).toEqual({ error: `cannot replay "checkout-o-1": workflow "checkout" is registered, but not at version 1` })
  })
})
