import type { IdempotencyKey } from "../brand.pure.ts"
import type { Request } from "./request.pure.ts"

/** One step of a workflow run: where it happened, what was asked and what came back. */
export type HistoryEntry = {
  readonly path: string
  readonly request: Request
  readonly result: unknown
}

export type History = readonly HistoryEntry[]

/**
 * The idempotency key for one step: derived from the workflow instance and the step's path, never
 * random, so a re-run of the same step carries the same key.
 */
export const stepKey = (workflowId: string, path: string): IdempotencyKey => `${workflowId}/${path}` as IdempotencyKey
