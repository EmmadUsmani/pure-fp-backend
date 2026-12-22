import * as fc from "fast-check"
import { describe, expect, expectTypeOf, it } from "vitest"
import { err, ok, type Result } from "../../../src/core/result.ts"
import {
  All,
  AwaitAny,
  Compensate,
  Now,
  SleepUntil,
  all,
  awaitAny,
  awaitSignal,
  call,
  compensateWith,
  retryUntilOk,
  defineWorkflow,
  drive,
  sleep,
  sleepUntil,
  withCompensation,
  type AwaitAnyTimeout,
  type Outcome,
  type Request,
  type Undo,
  type Unavailable,
} from "../../../src/core/workflow/index.ts"
import { Step, answering, labelOf } from "./support.ts"

const steps = function* (name: string, count: number): Generator<Request, readonly string[], unknown> {
  const values: string[] = []
  for (const index of Array.from({ length: count }, (_, position) => position)) {
    const outcome = yield* call(Step.make({ label: `${name}${index}` }))
    values.push(outcome.ok ? outcome.value : "unavailable")
  }
  return values
}

const run = <O>(body: () => Generator<Request, O, unknown>, answer: (request: Request) => unknown = (request) => ok(`<${labelOf(request)}>`)) =>
  drive(defineWorkflow({ name: "t" }, body), undefined, answering(answer))

/** The first request the registered undo yields, i.e. what the saga would run to reverse the step. */
const firstRequestOfUndo = (marker: Request | undefined): Request | undefined =>
  (marker?.payload as { readonly undo: Undo } | undefined)?.undo().next().value as Request | undefined

/** A branch that finishes without yielding anything. */
function* finished<A>(value: A): Generator<Request, A, unknown> {
  yield* []
  return value
}

const labelsOfRound = (request: Request): readonly string[] =>
  (request.payload as { readonly requests: readonly Request[] }).requests.map(labelOf)

describe("all", () => {
  it("runs branches of different lengths in lockstep rounds", () => {
    const { output, history } = run(function* () {
      return yield* all([steps("A", 2), steps("B", 1)])
    })
    expect(history.map((entry) => entry.request.type)).toEqual([All.type, All.type])
    expect(history.map((entry) => labelsOfRound(entry.request))).toEqual([["A0", "B0"], ["A1"]])
    expect(output).toEqual([["<A0>", "<A1>"], ["<B0>"]])
  })

  it("aligns results by branch whatever the branch lengths", async () => {
    await fc.assert(
      fc.property(fc.nat({ max: 4 }), fc.nat({ max: 4 }), fc.nat({ max: 4 }), (a, b, c) => {
        const { output, history } = run(function* () {
          return yield* all([steps("A", a), steps("B", b), steps("C", c)])
        })
        const labels = (name: string, count: number) => Array.from({ length: count }, (_, index) => `<${name}${index}>`)
        expect(output).toEqual([labels("A", a), labels("B", b), labels("C", c)])
        expect(history).toHaveLength(Math.max(a, b, c))
        expect(history.map((entry) => labelsOfRound(entry.request).length)).toEqual(
          Array.from({ length: Math.max(a, b, c) }, (_, round) => [a, b, c].filter((count) => count > round).length),
        )
      }),
    )
  })

  it("yields nothing for no branches or branches that never yield", () => {
    expect(run(() => all([])).output).toEqual([])
    const result = run(() => all([finished(7)]))
    expect(result.output).toEqual([7])
    expect(result.history).toHaveLength(0)
  })

  it("nests: a branch that is itself an all yields an All item inside the round", () => {
    const { output, history } = run(function* () {
      return yield* all([all([steps("X", 1), steps("Y", 1)]), steps("B", 1)])
    })
    expect(history).toHaveLength(1)
    const items = (history[0]?.request.payload as { readonly requests: readonly Request[] }).requests
    expect(items.map((item) => item.type)).toEqual([All.type, "Step"])
    expect(labelsOfRound(items[0] as Request)).toEqual(["X0", "Y0"])
    expect(output).toEqual([[["<X0>"], ["<Y0>"]], ["<B0>"]])
  })

  it("preserves tuple types of heterogeneous branches", () => {
    const text = () => finished("a")
    const count = () => finished(1)
    expectTypeOf(all([text(), count()])).toEqualTypeOf<Generator<Request, [string, number], unknown>>()
    expectTypeOf(all([steps("A", 1), count(), all([text()])])).toEqualTypeOf<
      Generator<Request, [readonly string[], number, [string]], unknown>
    >()
  })

  it("feeds a branch an Unavailable outcome if the whole round is unavailable", () => {
    const unavailable = drive(
      defineWorkflow({ name: "u" }, function* () {
        return yield* all([call(Step.make({ label: "A" }))])
      }),
      undefined,
      () => err({ tag: "Unavailable", requestType: All.type, detail: "down" }),
    )
    expect(unavailable.output).toEqual([
      { ok: false, error: { tag: "Unavailable", requestType: "Step", detail: "the parallel step was unavailable" } },
    ])
  })

  it("forwards Compensate markers between rounds, in branch order, without making them items", () => {
    const registering = function* (name: string): Generator<Request, string, unknown> {
      yield* withCompensation(Step.make({ label: name }), (value) => Step.make({ label: `undo-${value}` }))
      return name
    }
    const { output, history } = run(function* () {
      return yield* all([registering("A"), registering("B")])
    })
    expect(output).toEqual(["A", "B"])
    expect(history.map((entry) => entry.request.type)).toEqual([All.type, Compensate.type, Compensate.type])
    expect(history.slice(1).map((entry) => firstRequestOfUndo(entry.request))).toEqual([
      Step.make({ label: "undo-<A>" }),
      Step.make({ label: "undo-<B>" }),
    ])
  })
})

describe("sleep, awaitAny and awaitSignal", () => {
  it("builds a SleepUntil request", () => {
    const { history } = run(() => sleepUntil(5_000), () => ok(undefined))
    expect(history.map((entry) => entry.request)).toEqual([SleepUntil.make({ epochMillis: 5_000 })])
  })

  it("sleeps relative to the recorded Now", () => {
    const { history, output } = run(
      () => sleep(250),
      (request) => (request.type === Now.type ? ok({ epochMillis: 1_000 }) : ok(undefined)),
    )
    expect(history.map((entry) => entry.request)).toEqual([Now.make(), SleepUntil.make({ epochMillis: 1_250 })])
    expect(output).toEqual(ok(undefined))
  })

  it("is unavailable, without sleeping, when Now is unavailable", () => {
    const unavailable: Unavailable = { tag: "Unavailable", requestType: Now.type, detail: "down" }
    const { history, output } = run(() => sleep(250), () => err(unavailable))
    expect(history).toHaveLength(1)
    expect(output).toEqual(err(unavailable))
  })

  it("builds AwaitAny requests, with the deadline only when given", () => {
    const { history } = run(function* () {
      yield* awaitAny(["a", "b"])
      yield* awaitAny(["a"], { deadlineEpochMillis: 9 })
      yield* awaitSignal("paid", { deadlineEpochMillis: 10 })
      yield* awaitSignal("paid")
    }, () => err({ tag: "Timeout" }))
    expect(history.map((entry) => entry.request)).toEqual([
      AwaitAny.make({ signals: ["a", "b"] }),
      AwaitAny.make({ signals: ["a"], deadlineEpochMillis: 9 }),
      AwaitAny.make({ signals: ["paid"], deadlineEpochMillis: 10 }),
      AwaitAny.make({ signals: ["paid"] }),
    ])
    expect("deadlineEpochMillis" in (history[0]?.request.payload as object)).toBe(false)
  })

  it("returns the received signal, or Timeout", () => {
    const received = run(() => awaitAny(["a", "b"]), () => ok({ signal: "b", payload: 42 }))
    expect(received.output).toEqual(ok({ signal: "b", payload: 42 }))
    const narrowed = run(() => awaitSignal("a"), () => ok({ signal: "a", payload: 1 }))
    expect(narrowed.output).toEqual(ok({ signal: "a", payload: 1 }))
    const timedOut = run(() => awaitSignal("a"), () => err({ tag: "Timeout" }))
    expect(timedOut.output).toEqual(err({ tag: "Timeout" }))
  })

  it("types the outcomes", () => {
    expectTypeOf(awaitAny(["a"])).toEqualTypeOf<
      Generator<Request, Outcome<ReturnType<typeof AwaitAny.make>>, unknown>
    >()
    expectTypeOf<Outcome<ReturnType<typeof AwaitAny.make>>>().toEqualTypeOf<
      Result<AwaitAnyTimeout | Unavailable, { readonly signal: string; readonly payload: unknown }>
    >()
    expectTypeOf(awaitSignal("paid")).toEqualTypeOf<
      Generator<
        Request,
        Result<AwaitAnyTimeout | Unavailable, { readonly signal: "paid"; readonly payload: unknown }>,
        unknown
      >
    >()
    expectTypeOf(sleepUntil(1)).toEqualTypeOf<Generator<Request, Result<Unavailable, void>, unknown>>()
    expectTypeOf(sleep(1)).toEqualTypeOf<Generator<Request, Result<Unavailable, void>, unknown>>()
  })
})

describe("withCompensation", () => {
  it("registers undo(value) after a success and returns the outcome", () => {
    const { history, output } = run(
      () => withCompensation(Step.make({ label: "reserve" }), (value) => Step.make({ label: `release-${value}` })),
      () => ok("h1"),
    )
    expect(history.map((entry) => entry.request.type)).toEqual([Step.type, Compensate.type])
    expect(firstRequestOfUndo(history[1]?.request)).toEqual(Step.make({ label: "release-h1" }))
    expect(output).toEqual(ok("h1"))
  })

  it("registers nothing after a failure", () => {
    const failure: Unavailable = { tag: "Unavailable", requestType: "Step", detail: "x" }
    const { history, output } = run(
      () => withCompensation(Step.make({ label: "reserve" }), () => Step.make({ label: "undo" })),
      () => err(failure),
    )
    expect(history).toHaveLength(1)
    expect(output).toEqual(err(failure))
  })
})

describe("compensateWith", () => {
  it("yields one Compensate marker holding the thunk, without running it", () => {
    const ran = { count: 0 }
    const { history } = run(() =>
      compensateWith(function* () {
        yield* []
        ran.count += 1
        return ok(undefined)
      }),
    )
    expect(history.map((entry) => entry.request.type)).toEqual([Compensate.type])
    expect(ran.count).toBe(0)
  })
})

describe("retryUntilOk", () => {
  type Blip = { readonly tag: "Blip" }
  type Fatal = { readonly tag: "Fatal" }
  const isBlip = (error: Blip | Fatal): error is Blip => error.tag === "Blip"

  const attempt = (answers: readonly Result<Blip | Fatal, string>[]) => {
    const calls = { count: 0 }
    const step = function* (): Generator<Request, Result<Blip | Fatal, string>, unknown> {
      yield Step.make({ label: "attempt" })
      const answer = answers[calls.count] ?? ok("late")
      calls.count += 1
      return answer
    }
    return { step, calls }
  }

  const clock = (request: Request): unknown =>
    request.type === Now.type ? ok({ epochMillis: 0 }) : request.type === SleepUntil.type ? ok(undefined) : ok("done")

  it("returns the first ok without sleeping", () => {
    const { step, calls } = attempt([ok("first")])
    const { output, history } = run(() => retryUntilOk(step, isBlip), clock)
    expect(output).toEqual(ok("first"))
    expect(calls.count).toBe(1)
    expect(history).toHaveLength(1)
  })

  it("retries transient errors with a doubling sleep and then succeeds", () => {
    const { step, calls } = attempt([err({ tag: "Blip" }), err({ tag: "Blip" }), ok("third")])
    const { output, history } = run(() => retryUntilOk(step, isBlip), clock)
    expect(output).toEqual(ok("third"))
    expect(calls.count).toBe(3)
    expect(history.filter((entry) => entry.request.type === SleepUntil.type).map((entry) => entry.request.payload)).toEqual([
      { epochMillis: 1_000 },
      { epochMillis: 2_000 },
    ])
  })

  it("caps the sleep at 60 seconds", () => {
    const { step } = attempt(Array.from({ length: 9 }, () => err({ tag: "Blip" } as const)))
    const { history } = run(() => retryUntilOk(step, isBlip), clock)
    const waits = history
      .filter((entry) => entry.request.type === SleepUntil.type)
      .map((entry) => (entry.request.payload as { readonly epochMillis: number }).epochMillis)
    expect(waits).toEqual([1, 2, 4, 8, 16, 32, 60, 60, 60].map((seconds) => seconds * 1_000))
  })

  it("returns a permanent error immediately and drops the transient errors from the type", () => {
    const { step, calls } = attempt([err({ tag: "Fatal" }), ok("never")])
    const { output } = run(() => retryUntilOk(step, isBlip), clock)
    expect(output).toEqual(err({ tag: "Fatal" }))
    expect(calls.count).toBe(1)
    expectTypeOf(retryUntilOk(step, isBlip)).toEqualTypeOf<Generator<Request, Result<Fatal, string>, unknown>>()
  })
})
