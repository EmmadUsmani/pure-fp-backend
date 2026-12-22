import { runEphemeral } from "../../../app/runtime/index.ts"
import type { HandleMessageArgs, MessageOutcome } from "../../../app/consumers/rabbit.ts"

const isUnavailable = (output: unknown): boolean =>
  typeof output === "object" &&
  output !== null &&
  "ok" in output &&
  output.ok === false &&
  "error" in output &&
  typeof output.error === "object" &&
  output.error !== null &&
  "tag" in output.error &&
  output.error.tag === "Unavailable"

/**
 * A stand-in for the shared `handleMessage`, for these tests only: it validates the payload (an invalid one
 * is `dead`), runs the workflow ephemerally under the message's inbox key (`msg:<messageId>`), retries when
 * the workflow could not get an answer, and treats a domain error as handled. It has no inbox.
 */
export const handleMessage = async <Decoded, I, O>(args: HandleMessageArgs<Decoded, I, O>): Promise<MessageOutcome> => {
  const decoded = await args.schema["~standard"].validate(args.payload)
  if (decoded.issues !== undefined) return "dead"
  const run = await runEphemeral(args.workflow, args.toInput(decoded.value), {
    ...args.runtime,
    workflowId: `msg:${args.messageId}`,
  })
  return !run.ok || isUnavailable(run.output) ? "retry" : "done"
}
