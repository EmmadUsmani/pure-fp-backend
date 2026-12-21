import type { Handler, Handlers, HandlerContext } from "../../../app/runtime/handler.ts"
import { stepKey, type RequestDefinition } from "../../../core/workflow/index.ts"

export const fakeContext: HandlerContext = {
  workflowId: "wf",
  path: "0",
  idempotencyKey: stepKey("wf", "0"),
  signal: new AbortController().signal,
}

/** Calls the handler registered for `definition` directly, as the runtime would. */
export const invoke = <Type extends string, Payload, E, A>(
  handlers: Handlers,
  definition: RequestDefinition<Type, Payload, E, A>,
  payload: Payload,
) => (handlers[definition.type] as Handler<Payload, E, A>)(payload, fakeContext)
