import type { Result } from "../../core/result.ts"
import type { Workflow } from "../../core/workflow/index.ts"
import type { StandardSchemaV1 } from "../http/index.ts"
import { runEphemeral, type RuntimeOptions } from "../runtime/index.ts"

/**
 * What a broker adapter does with a message once `handleMessage` has looked at it:
 * `done` acknowledges it, `retry` leaves it unacknowledged to be delivered again, `dead` sets it aside
 * (a dead-letter queue) and acknowledges it so the messages behind it are not blocked.
 */
export type MessageOutcome = "done" | "retry" | "dead"

export type HandleMessageOptions<Message, Input, Output extends Result<unknown, unknown>> = {
  /** The broker's stable identifier for the message: the same on every redelivery. It is the inbox key. */
  readonly messageId: string
  /** The decoded body of the message, before validation. */
  readonly payload: unknown
  readonly schema: StandardSchemaV1<unknown, Message>
  readonly workflow: Workflow<Input, Output>
  readonly toInput: (message: Message) => Input
  /** The handlers (and retry policies) the workflow runs with; the workflow id is the message's, not the caller's. */
  readonly runtime: Omit<RuntimeOptions, "workflowId">
  /** Which delivery attempt this is, counting from 1. Default 1. */
  readonly attempt?: number
  /** A failed attempt that is not below this one is `dead` instead of `retry`. Default 5. */
  readonly maxAttempts?: number
  /** Where outcomes are reported. Default `console.log`. */
  readonly log?: (message: string) => void
}

export const defaultMaxAttempts = 5

/** The workflow instance a message runs as. The message id is the inbox key: see `handleMessage`. */
export const messageWorkflowId = (messageId: string): string => `msg:${messageId}`

const isUnavailable = (error: unknown): boolean =>
  typeof error === "object" && error !== null && "tag" in error && error.tag === "Unavailable"

const describe = (thrown: unknown): string => (thrown instanceof Error ? thrown.message : String(thrown))

type Decoded<Message> = { readonly ok: true; readonly value: Message } | { readonly ok: false; readonly reason: string }

const decode = async <Message>(schema: StandardSchemaV1<unknown, Message>, payload: unknown): Promise<Decoded<Message>> => {
  try {
    const result = await schema["~standard"].validate(payload)
    return result.issues === undefined
      ? { ok: true, value: result.value }
      : { ok: false, reason: result.issues.map(({ message }) => message).join("; ") }
  } catch (thrown) {
    return { ok: false, reason: describe(thrown) }
  }
}

/**
 * Validates one message and runs its workflow, and says what the broker adapter should do with the message.
 *
 * This is the inbox. The workflow runs as `msg:<messageId>`, so every step's idempotency key derives from the
 * message id. A redelivery (or a second copy the broker's at-least-once delivery produced) replays the same
 * keys, and the framework's own deduplication answers the steps that already happened instead of repeating
 * them: `dbHandler` and its `processed_requests` table in Postgres, the provider's idempotency key for
 * payments. No inbox table of the consumer's own is needed; the mapping from message id to workflow id is the
 * inbox key.
 *
 * - A payload the schema rejects, or that `toInput` cannot map, is `dead`: redelivering it cannot help.
 * - A crashed workflow or an `Unavailable` result is `retry`, until `maxAttempts` attempts have failed, then `dead`.
 * - A domain error (the order was refused, say) is `done`: the message was processed, and the answer is logged.
 *   Retrying would only get the same refusal.
 */
export const handleMessage = async <Message, Input, Output extends Result<unknown, unknown>>({
  messageId,
  payload,
  schema,
  workflow,
  toInput,
  runtime,
  attempt = 1,
  maxAttempts = defaultMaxAttempts,
  log = console.log,
}: HandleMessageOptions<Message, Input, Output>): Promise<MessageOutcome> => {
  const decoded = await decode(schema, payload)
  if (!decoded.ok) {
    log(`message ${messageId} is invalid: ${decoded.reason}`)
    return "dead"
  }

  const input = ((): Result<string, Input> => {
    try {
      return { ok: true, value: toInput(decoded.value) }
    } catch (thrown) {
      return { ok: false, error: describe(thrown) }
    }
  })()
  if (!input.ok) {
    log(`message ${messageId} cannot be mapped to ${workflow.name} input: ${input.error}`)
    return "dead"
  }

  const run = await runEphemeral(workflow, input.value, { ...runtime, workflowId: messageWorkflowId(messageId) })

  const failure = !run.ok ? run.error.message : !run.output.ok && isUnavailable(run.output.error) ? JSON.stringify(run.output.error) : undefined
  if (failure === undefined) {
    if (run.ok && !run.output.ok) log(`message ${messageId}: ${workflow.name} refused it: ${JSON.stringify(run.output.error)}`)
    return "done"
  }

  if (attempt >= maxAttempts) {
    log(`message ${messageId}: ${workflow.name} failed on attempt ${attempt} of ${maxAttempts}, giving up: ${failure}`)
    return "dead"
  }
  log(`message ${messageId}: ${workflow.name} failed on attempt ${attempt} of ${maxAttempts}, will retry: ${failure}`)
  return "retry"
}
