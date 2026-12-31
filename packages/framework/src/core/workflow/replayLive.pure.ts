import { deepEqual } from "./equal.pure.ts"
import { Patched } from "./framework.pure.ts"
import type { History } from "./history.pure.ts"
import type { Request } from "./request.pure.ts"
import type { Replayed } from "./replay.pure.ts"
import type { Workflow } from "./workflow.pure.ts"

/** Where a workflow stands after a replay or a step, with the generator still running at that point. */
export type Live<O> = {
  readonly replayed: Replayed<O>
  /** Positioned after the history; when `replayed` is `next` it is suspended at that request. Unusable after `done` or a failure. */
  readonly generator: Generator<Request, O, unknown>
}

type Resumed<O> = Extract<Replayed<O>, { readonly tag: "next" | "done" }>

/**
 * `replay`, but it hands back the generator it ran, so a worker that holds an instance can keep feeding it
 * results (`feedLive`) instead of replaying the history again. The verdict is always the one `replay` gives.
 */
export const replayLive = <I, O>(workflow: Workflow<I, O>, input: I, history: History): Live<O> => {
  const generator = workflow.body(input)
  let step = generator.next()
  let index = 0
  while (step.done !== true) {
    const entry = history[index]
    if (entry === undefined) return { replayed: { tag: "next", path: String(index), request: step.value }, generator }
    if (step.value.type === Patched.type && !deepEqual(entry.request, step.value)) {
      step = generator.next(false)
      continue
    }
    if (!deepEqual(entry.request, step.value)) {
      return {
        replayed: { tag: "nonDeterminism", path: String(index), recorded: entry.request, yielded: step.value },
        generator,
      }
    }
    step = generator.next(entry.result)
    index += 1
  }
  const replayed: Replayed<O> =
    index < history.length ? { tag: "historyTooLong", path: String(index) } : { tag: "done", output: step.value }
  return { replayed, generator }
}

/** Answers the request the generator is suspended at with `result`; `path` is the index the next request will have. */
export const feedLive = <O>(generator: Generator<Request, O, unknown>, result: unknown, path: string): Resumed<O> => {
  const step = generator.next(result)
  return step.done === true ? { tag: "done", output: step.value } : { tag: "next", path, request: step.value }
}
