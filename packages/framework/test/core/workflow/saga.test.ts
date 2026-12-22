import * as fc from "fast-check"
import { describe, expect, it } from "vitest"
import { err, ok, type Result } from "../../../src/core/result.ts"
import {
  All,
  Compensate,
  Now,
  SleepUntil,
  all,
  call,
  compensateWith,
  defineWorkflow,
  drive,
  saga,
  withCompensation,
  type Request,
  type Unavailable,
} from "../../../src/core/workflow/index.ts"
import { Step, answering, labelOf } from "./support.ts"

const step = (label: string): Request => Step.make({ label })
const unavailable: Unavailable = { tag: "Unavailable", requestType: "Step", detail: "down" }

/** Reserves `label` (compensated by `undo-label`) and returns it. */
const reserve = (label: string) => withCompensation(step(label), () => step(`undo-${label}`))

const runSaga = (
  body: () => Generator<Request, Result<string, string>, unknown>,
  answer: (request: Request) => unknown = () => ok("done"),
) => drive(defineWorkflow({ name: "s" }, () => saga(body())), undefined, answering(answer))

const stepLabels = (requests: readonly Request[]): readonly string[] =>
  requests.filter((request) => request.type === Step.type).map(labelOf)

describe("saga with sub-workflow undos", () => {
  const undoInTwoSteps = (label: string) =>
    function* (): Generator<Request, Result<unknown, unknown>, unknown> {
      const first = yield* call(step(`${label}-load`))
      if (!first.ok) return first
      return yield* call(step(`${label}-save`))
    }

  it("runs a registered thunk as a sub-workflow, in reverse order, after a failure", () => {
    const { output, history } = runSaga(function* () {
      yield* compensateWith(undoInTwoSteps("a"))
      yield* compensateWith(undoInTwoSteps("b"))
      return err("boom")
    })
    expect(output).toEqual(err("boom"))
    expect(history.map((entry) => labelOf(entry.request))).toEqual(["b-load", "b-save", "a-load", "a-save"])
  })

  it("re-runs the whole thunk from its first step when it fails part-way", () => {
    const attempts = { saves: 0 }
    const { history } = runSaga(
      function* () {
        yield* compensateWith(undoInTwoSteps("a"))
        return err("boom")
      },
      (request) => {
        if (request.type === Now.type) return ok({ epochMillis: 0 })
        if (request.type === SleepUntil.type) return ok(undefined)
        if (labelOf(request) !== "a-save") return ok("done")
        attempts.saves += 1
        return attempts.saves === 1 ? err(unavailable) : ok("saved")
      },
    )
    expect(stepLabels(history.map((entry) => entry.request))).toEqual(["a-load", "a-save", "a-load", "a-save"])
  })

  it("discards thunks on success without running them", () => {
    const { output, history } = runSaga(function* () {
      yield* compensateWith(undoInTwoSteps("a"))
      return ok("fine")
    })
    expect(output).toEqual(ok("fine"))
    expect(history).toEqual([])
  })
})

describe("saga", () => {
  it("discards compensations on success", () => {
    const { output, history } = runSaga(function* () {
      yield* reserve("a")
      yield* reserve("b")
      return ok("fine")
    })
    expect(output).toEqual(ok("fine"))
    expect(history.map((entry) => labelOf(entry.request))).toEqual(["a", "b"])
  })

  it("runs both undos in reverse order after a failure and returns the original error", () => {
    const { output, history } = runSaga(function* () {
      yield* reserve("a")
      yield* reserve("b")
      return err("boom")
    })
    expect(output).toEqual(err("boom"))
    expect(history.map((entry) => labelOf(entry.request))).toEqual(["a", "b", "undo-b", "undo-a"])
  })

  it("does not undo a step that failed", () => {
    const { history } = runSaga(
      function* () {
        yield* reserve("a")
        yield* reserve("b")
        return err("boom")
      },
      (request) => (labelOf(request) === "b" ? err(unavailable) : ok("done")),
    )
    expect(history.map((entry) => labelOf(entry.request))).toEqual(["a", "b", "undo-a"])
  })

  it("retries an undo that is unavailable, with growing sleeps, until it succeeds", () => {
    const attempts = { undoA: 0 }
    const { output, history } = runSaga(
      function* () {
        yield* reserve("a")
        return err("boom")
      },
      (request) => {
        if (request.type === Now.type) return ok({ epochMillis: 10_000 })
        if (request.type === SleepUntil.type) return ok(undefined)
        if (labelOf(request) !== "undo-a") return ok("done")
        attempts.undoA += 1
        return attempts.undoA <= 2 ? err(unavailable) : ok("undone")
      },
    )
    expect(output).toEqual(err("boom"))
    expect(history.map((entry) => entry.request)).toEqual([
      step("a"),
      step("undo-a"),
      Now.make(),
      SleepUntil.make({ epochMillis: 11_000 }),
      step("undo-a"),
      Now.make(),
      SleepUntil.make({ epochMillis: 12_000 }),
      step("undo-a"),
    ])
  })

  it("doubles the backoff up to 60 seconds", () => {
    const attempts = { count: 0 }
    const { history } = runSaga(
      function* () {
        yield* reserve("a")
        return err("boom")
      },
      (request) => {
        if (request.type === Now.type) return ok({ epochMillis: 0 })
        if (request.type === SleepUntil.type) return ok(undefined)
        if (labelOf(request) !== "undo-a") return ok("done")
        attempts.count += 1
        return attempts.count <= 9 ? err(unavailable) : ok("undone")
      },
    )
    const waits = history
      .filter((entry) => entry.request.type === SleepUntil.type)
      .map((entry) => (entry.request.payload as { readonly epochMillis: number }).epochMillis)
    expect(waits).toEqual([1, 2, 4, 8, 16, 32, 60, 60, 60].map((seconds) => seconds * 1_000))
  })

  it("retries on a domain error outcome too, not only on Unavailable", () => {
    const attempts = { count: 0 }
    const { history } = runSaga(
      function* () {
        yield* reserve("a")
        return err("boom")
      },
      (request) => {
        if (request.type === Now.type) return ok({ epochMillis: 0 })
        if (request.type === SleepUntil.type) return ok(undefined)
        if (labelOf(request) !== "undo-a") return ok("done")
        attempts.count += 1
        return attempts.count === 1 ? err({ tag: "Busy" }) : ok("undone")
      },
    )
    expect(stepLabels(history.map((entry) => entry.request))).toEqual(["a", "undo-a", "undo-a"])
  })

  it("honours compensations registered inside all branches, undoing in registration order reversed", () => {
    const { output, history } = runSaga(function* () {
      yield* all([reserve("a"), reserve("b")])
      return err("boom")
    })
    expect(output).toEqual(err("boom"))
    const topLevel = history.map((entry) => entry.request)
    expect(topLevel.map((request) => request.type)).toEqual([All.type, Step.type, Step.type])
    expect(topLevel.slice(1).map(labelOf)).toEqual(["undo-b", "undo-a"])
  })

  it("keeps compensations from earlier steps when a later all fails", () => {
    const { history } = runSaga(function* () {
      yield* reserve("first")
      yield* all([reserve("a"), call(step("plain"))])
      return err("boom")
    })
    expect(stepLabels(history.map((entry) => entry.request))).toEqual(["first", "undo-a", "undo-first"])
  })

  it("never lets a Compensate marker escape, for any mix of steps and outcomes", async () => {
    await fc.assert(
      fc.property(fc.array(fc.boolean(), { maxLength: 6 }), fc.boolean(), fc.boolean(), (inAll, succeeds, shortCircuit) => {
        const labels = inAll.map((_, index) => `s${index}`)
        const { output, history } = runSaga(function* () {
          yield* all(labels.filter((_, index) => inAll[index] === true).map(reserve))
          yield* all(labels.filter((_, index) => inAll[index] !== true).map(reserve))
          if (shortCircuit) return err("early")
          return succeeds ? ok("fine") : err("boom")
        })
        expect(history.some((entry) => entry.request.type === Compensate.type)).toBe(false)
        const registered = [
          ...labels.filter((_, index) => inAll[index] === true),
          ...labels.filter((_, index) => inAll[index] !== true),
        ]
        const undone = stepLabels(history.map((entry) => entry.request)).filter((label) => label.startsWith("undo-"))
        if (shortCircuit || !succeeds) {
          expect(output.ok).toBe(false)
          expect(undone).toEqual(registered.toReversed().map((label) => `undo-${label}`))
        } else {
          expect(output).toEqual(ok("fine"))
          expect(undone).toEqual([])
        }
      }),
    )
  })
})
