import { deepEqual } from "./equal.pure.ts"
import { Patched } from "./framework.pure.ts"
import type { History } from "./history.pure.ts"
import type { Request } from "./request.pure.ts"
import type { Workflow } from "./workflow.pure.ts"

export type Replayed<O> =
  /** The first yield with no recorded result: what the interpreter must do next. */
  | { readonly tag: "next"; readonly path: string; readonly request: Request }
  | { readonly tag: "done"; readonly output: O }
  /** The code now yields something other than what the history recorded at `path`. */
  | { readonly tag: "nonDeterminism"; readonly path: string; readonly recorded: Request; readonly yielded: Request }
  /** The history has an entry at `path` but the workflow finished before reaching it. */
  | { readonly tag: "historyTooLong"; readonly path: string }

/**
 * Rebuilds where a workflow is by running a fresh generator against its recorded history: each yielded
 * request is checked against the entry at the same index and answered with its recorded result.
 * Pure: the history is never modified and no generator is shared between calls.
 *
 * `Patched` markers are answered here, not compared (see `patched`): a recorded `Patched` entry with the same id is
 * consumed and its result fed back; any other entry means the history predates the patch, so the workflow gets
 * `false` and the entry is left for the next request; no entry means a new execution, so it is a `next` request.
 */
export const replay = <I, O>(workflow: Workflow<I, O>, input: I, history: History): Replayed<O> => {
  const generator = workflow.body(input)
  let step = generator.next()
  let index = 0
  while (step.done !== true) {
    const entry = history[index]
    if (entry === undefined) return { tag: "next", path: String(index), request: step.value }
    if (step.value.type === Patched.type && !deepEqual(entry.request, step.value)) {
      step = generator.next(false)
      continue
    }
    if (!deepEqual(entry.request, step.value)) {
      return { tag: "nonDeterminism", path: String(index), recorded: entry.request, yielded: step.value }
    }
    step = generator.next(entry.result)
    index += 1
  }
  return index < history.length ? { tag: "historyTooLong", path: String(index) } : { tag: "done", output: step.value }
}
