import type { History } from "./history.pure.ts"
import type { Request } from "./request.pure.ts"
import type { Workflow } from "./workflow.pure.ts"

export type Driven<O> = { readonly output: O; readonly history: History }

/**
 * Runs a workflow to completion against a pure `respond` function, recording each step.
 * The pure counterpart of the runtime's interpreter: tests and models use it to answer requests
 * without any I/O. Step paths are the step's index.
 */
export const drive = <I, O>(workflow: Workflow<I, O>, input: I, respond: (request: Request) => unknown): Driven<O> => {
  const generator = workflow.body(input)
  const go = (next: IteratorResult<Request, O>, history: History): Driven<O> => {
    if (next.done === true) return { output: next.value, history }
    const result = respond(next.value)
    return go(generator.next(result), [...history, { path: String(history.length), request: next.value, result }])
  }
  return go(generator.next(), [])
}
