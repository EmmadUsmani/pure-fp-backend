import type { IdempotencyKey } from "../../core/brand.ts"
import type { Result } from "../../core/result.ts"
import type { RequestDefinition } from "../../core/workflow/index.ts"

/** What the runtime tells an adapter about the step it is carrying out. */
export type HandlerContext = {
  readonly workflowId: string
  readonly path: string
  /** Stable across retries and re-runs of this step: forward it to any external system. */
  readonly idempotencyKey: IdempotencyKey
  /** Aborted when the step times out or the run is interrupted. */
  readonly signal: AbortSignal
}

/**
 * Carries out one request type. Adapters are plain async functions: a domain failure is an `err`
 * result; a rejection means "no answer" and is retried, then reported to the workflow as `Unavailable`.
 */
export type Handler<Payload, E, A> = (payload: Payload, context: HandlerContext) => Promise<Result<E, A>>

/** Handlers keyed by request type. Each one was type-checked against its definition by `handler`. */
export type Handlers = Readonly<Record<string, Handler<never, unknown, unknown>>>

export const handler = <Type extends string, Payload, E, A>(
  definition: RequestDefinition<Type, Payload, E, A>,
  run: Handler<Payload, E, A>,
): Handlers => ({ [definition.type]: run })

export const combineHandlers = (...sets: readonly Handlers[]): Handlers =>
  sets.reduce<Handlers>((all, set) => ({ ...all, ...set }), {})
