import { describe, expect, expectTypeOf, it } from "vitest"
import { ok } from "../../../src/core/result.ts"
import {
  ContinueAsNew,
  call,
  continueAsNew,
  defineWorkflow,
  replay,
  type History,
  type Request,
  type Workflow,
} from "../../../src/core/workflow/index.ts"
import { Step } from "./support.ts"

type CounterInput = { readonly count: number; readonly goal: number }

const STEPS_PER_RUN = 3

function* ticks(from: number, to: number): Generator<Request, void, unknown> {
  if (from >= to) return
  yield* call(Step.make({ label: String(from) }))
  yield* ticks(from + 1, to)
}

/** Counts up to `goal`, `STEPS_PER_RUN` steps per run, then continues as new with the progress so far. */
const counter = defineWorkflow({ name: "counter" }, function* (input: CounterInput) {
  const reached = Math.min(input.count + STEPS_PER_RUN, input.goal)
  yield* ticks(input.count, reached)
  if (reached >= input.goal) return reached
  return yield* continueAsNew({ count: reached, goal: input.goal })
})

type Finished<O> = { readonly output: O; readonly runs: number; readonly longestRun: number }

/** The runtime's loop: answer requests; on `ContinueAsNew`, end the run and restart with an empty history. */
const runToCompletion = <I, O>(workflow: Workflow<I, O>, input: I): Finished<O> => {
  const go = (current: I, runs: number, longestRun: number): Finished<O> => {
    const generator = workflow.body(current)
    const step = (result: IteratorResult<Request, O>, length: number): Finished<O> => {
      if (result.done === true) return { output: result.value, runs, longestRun: Math.max(longestRun, length) }
      if (result.value.type === ContinueAsNew.type) {
        const next = (result.value.payload as { readonly input: I }).input
        return go(next, runs + 1, Math.max(longestRun, length))
      }
      return step(generator.next(ok(undefined)), length + 1)
    }
    return step(generator.next(), 0)
  }
  return go(input, 1, 0)
}

describe("continueAsNew", () => {
  it("yields one ContinueAsNew request carrying the new input", () => {
    const generator = continueAsNew({ count: 3 })
    expect(generator.next()).toEqual({ done: false, value: ContinueAsNew.make({ input: { count: 3 } }) })
  })

  it("types the generator as never returning", () => {
    expectTypeOf(continueAsNew(1)).toEqualTypeOf<Generator<Request, never, unknown>>()
  })

  it("lets a counter reach its goal by restarting with the new input, with bounded runs", () => {
    const finished = runToCompletion(counter, { count: 0, goal: 10 })
    expect(finished.output).toEqual(10)
    expect(finished.runs).toBe(4)
    expect(finished.longestRun).toBe(STEPS_PER_RUN)
  })

  it("reaches a goal within one run without continuing", () => {
    expect(runToCompletion(counter, { count: 0, goal: 2 })).toEqual({ output: 2, runs: 1, longestRun: 2 })
  })

  describe("misuse: resuming the generator after the yield", () => {
    it("asks again instead of continuing, whatever the answer", () => {
      const generator = continueAsNew("next")
      const request = ContinueAsNew.make({ input: "next" })
      expect(generator.next().value).toEqual(request)
      expect(generator.next(ok(undefined))).toEqual({ done: false, value: request })
      expect(generator.next(undefined)).toEqual({ done: false, value: request })
    })

    const afterwards = defineWorkflow({ name: "after" }, function* (input: string) {
      yield* continueAsNew(input)
      yield* call(Step.make({ label: "unreachable" }))
      return "done"
    })

    it("replays a history that ends at the ContinueAsNew as that same request still pending", () => {
      const history: History = [{ path: "0", request: ContinueAsNew.make({ input: "a" }), result: null }]
      expect(replay(afterwards, "a", [])).toEqual({ tag: "next", path: "0", request: ContinueAsNew.make({ input: "a" }) })
      expect(replay(afterwards, "a", history)).toEqual({
        tag: "next",
        path: "1",
        request: ContinueAsNew.make({ input: "a" }),
      })
    })

    it("reports a history that goes on past the ContinueAsNew as non-determinism", () => {
      const history: History = [
        { path: "0", request: ContinueAsNew.make({ input: "a" }), result: null },
        { path: "1", request: Step.make({ label: "unreachable" }), result: ok("x") },
      ]
      expect(replay(afterwards, "a", history)).toEqual({
        tag: "nonDeterminism",
        path: "1",
        recorded: Step.make({ label: "unreachable" }),
        yielded: ContinueAsNew.make({ input: "a" }),
      })
    })
  })
})
