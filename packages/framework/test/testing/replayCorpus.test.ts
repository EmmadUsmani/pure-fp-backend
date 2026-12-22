import { describe, expect, it } from "vitest"
import { replayEntry, type CorpusEntry } from "../../src/testing/replayCorpus.ts"
import { call, defineRequest, defineWorkflow, drive } from "../../src/core/workflow/index.ts"
import { ok } from "../../src/core/result.ts"

const Reserve = defineRequest<{ readonly sku: string }, never, string>()("Reserve")
const Charge = defineRequest<{ readonly cents: number }, never, string>()("Charge")
const Notify = defineRequest<{ readonly to: string }>()("Notify")

type Input = { readonly sku: string }

const orderV1 = defineWorkflow({ name: "order" }, function* (input: Input) {
  yield* call(Reserve.make({ sku: input.sku }))
  yield* call(Charge.make({ cents: 500 }))
  return "paid" as const
})

/** The same workflow after a deploy that charges before it reserves. */
const reordered = defineWorkflow({ name: "order" }, function* (input: Input) {
  yield* call(Charge.make({ cents: 500 }))
  yield* call(Reserve.make({ sku: input.sku }))
  return "paid" as const
})

/** The same workflow after a deploy that adds a step at the end. */
const extended = defineWorkflow({ name: "order" }, function* (input: Input) {
  yield* call(Reserve.make({ sku: input.sku }))
  yield* call(Charge.make({ cents: 500 }))
  yield* call(Notify.make({ to: input.sku }))
  return "paid" as const
})

/** The same workflow after a deploy that stops after reserving. */
const shortened = defineWorkflow({ name: "order" }, function* (input: Input) {
  yield* call(Reserve.make({ sku: input.sku }))
  return "paid" as const
})

const recorded = drive(orderV1, { sku: "a" }, () => ok("id"))
const entry: CorpusEntry = { name: "order-a", workflow: "order", input: { sku: "a" }, history: recorded.history }

describe("replayEntry", () => {
  it("passes a history the current code replays to the end", () => {
    expect(replayEntry([orderV1], entry)).toEqual({ ok: true })
  })

  it("passes a history of a run that was still in flight: the code asks for the next step", () => {
    expect(replayEntry([orderV1], { ...entry, history: recorded.history.slice(0, 1) })).toEqual({ ok: true })
    expect(replayEntry([extended], entry)).toEqual({ ok: true })
  })

  it("fails when the code now yields a different request than the one recorded", () => {
    expect(replayEntry([reordered], entry)).toEqual({
      ok: false,
      reason: "nonDeterminism at step 0: recorded Reserve, the code now yields Charge",
    })
  })

  it("fails when the workflow finishes before the end of the history", () => {
    expect(replayEntry([shortened], entry)).toEqual({
      ok: false,
      reason: "the history has an entry at step 1, but the workflow finished before it",
    })
  })

  it("replays against the version the instance started with", () => {
    const v2 = defineWorkflow({ name: "order", version: 2 }, reordered.body)
    expect(replayEntry([orderV1, v2], entry)).toEqual({ ok: true })
    expect(replayEntry([orderV1, v2], { ...entry, version: 2 })).toMatchObject({ ok: false })
  })

  it("fails for a workflow or a version the code does not have", () => {
    expect(replayEntry([], entry)).toEqual({ ok: false, reason: `workflow "order" is not registered` })
    expect(replayEntry([orderV1], { ...entry, version: 3 })).toEqual({
      ok: false,
      reason: `workflow "order" is registered, but not at version 3`,
    })
  })

  it("reports a body that throws on the recorded input", () => {
    const throwing = defineWorkflow({ name: "order" }, function* (input: Input) {
      if (input.sku === "a") throw new Error("cannot read the input")
      yield* call(Reserve.make({ sku: input.sku }))
      return "x" as const
    })
    expect(replayEntry([throwing], entry)).toEqual({ ok: false, reason: "the workflow body threw: cannot read the input" })
  })
})
