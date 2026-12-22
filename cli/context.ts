import type { Workflow } from "@pure-fp-backend/framework"
import type { WorkflowStore } from "@pure-fp-backend/framework/runtime"

/** What a command needs: the store to read, the code to replay against and where to print. */
export type CliContext = {
  readonly store: WorkflowStore
  readonly workflows: readonly Workflow<never, unknown>[]
  readonly out: (line: string) => void
}

/** 0 success, 1 the request could not be answered (unknown id, bad step, workflow not registered), 2 bad usage. */
export type ExitCode = 0 | 1 | 2

export type OutputOptions = { readonly json: boolean }

/** Prints `message` (as `{ "error": … }` under `--json`) and returns the failure exit code. */
export const fail = (context: CliContext, { json }: OutputOptions, message: string, code: 1 | 2 = 1): ExitCode => {
  context.out(json ? JSON.stringify({ error: message }, null, 2) : `error: ${message}`)
  return code
}
