import type { Outcome, Request } from "./request.pure.ts"

/** A workflow body: a generator that yields requests and returns its output. It never performs I/O. */
export type WorkflowBody<I, O> = (input: I) => Generator<Request, O, unknown>

export type Durability = "ephemeral" | "durable"

export type Workflow<I = never, O = unknown> = {
  readonly name: string
  /** Bump when a change would alter the requests an in-flight instance yields. */
  readonly version: number
  /** Ephemeral workflows run in memory with no stored history; durable ones persist it. */
  readonly durability: Durability
  readonly body: WorkflowBody<I, O>
}

export const defineWorkflow = <I, O>(
  options: { readonly name: string; readonly version?: number; readonly durability?: Durability },
  body: WorkflowBody<I, O>,
): Workflow<I, O> => ({
  name: options.name,
  version: options.version ?? 1,
  durability: options.durability ?? "ephemeral",
  body,
})

/** Yields one request and returns its outcome, typed from the request's definition. Use with `yield*`. */
export function* call<R extends Request>(request: R): Generator<Request, Outcome<R>, unknown> {
  return (yield request) as Outcome<R>
}
