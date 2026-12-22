import { stepKey, type RequestDefinition } from "@pure-fp-backend/framework"
import type { Handler, Handlers } from "@pure-fp-backend/framework/runtime"

/**
 * Calls handlers the way the interpreter does, with a new idempotency key for every call: a store that
 * deduplicates by key (the Postgres one does) must see each call as a distinct step.
 */
export const invoker = (handlers: Handlers) => {
  const state = { calls: 0 }
  return <Type extends string, Payload, E, A>(definition: RequestDefinition<Type, Payload, E, A>, payload: Payload) => {
    const path = String(state.calls++)
    return (handlers[definition.type] as Handler<Payload, E, A>)(payload, {
      workflowId: "contract",
      path,
      idempotencyKey: stepKey("contract", path),
      signal: new AbortController().signal,
    })
  }
}
