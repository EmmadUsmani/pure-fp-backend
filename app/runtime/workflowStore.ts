import type { Result } from "../../core/result.ts"
import type { History, HistoryEntry } from "../../core/workflow/index.ts"

export type InstanceStatus = "running" | "waiting" | "completed" | "failed"

/** What a parked instance is waiting for. */
export type Waiting =
  | { readonly kind: "signal"; readonly signals: readonly string[]; readonly deadlineEpochMillis?: number }
  | { readonly kind: "timer"; readonly wakeAtEpochMillis: number }

export type WorkflowInstance = {
  readonly id: string
  readonly name: string
  readonly version: number
  readonly input: unknown
  readonly status: InstanceStatus
  readonly waiting?: Waiting
  readonly output?: unknown
  readonly error?: string
}

/** The state `setStatus` writes; `waiting`, `output` and `error` are replaced, so leaving one out clears it. */
export type StatusPatch = {
  readonly status: InstanceStatus
  readonly waiting?: Waiting
  readonly output?: unknown
  readonly error?: string
}

export type HistoryConflict = { readonly tag: "HistoryConflict" }

export type QueuedSignal = { readonly signal: string; readonly payload: unknown }

/** Where durable workflow instances, their histories and their pending signals live. */
export interface WorkflowStore {
  /** Idempotent by id: creating an existing id changes nothing and reports `created: false`. */
  create(instance: {
    readonly id: string
    readonly name: string
    readonly version: number
    readonly input: unknown
  }): Promise<{ readonly created: boolean }>
  load(id: string): Promise<{ readonly instance: WorkflowInstance; readonly history: History } | undefined>
  /** Appends only if the history still has `expectedLength` entries; otherwise someone else advanced it. */
  append(id: string, entry: HistoryEntry, expectedLength: number): Promise<Result<HistoryConflict, void>>
  setStatus(id: string, patch: StatusPatch): Promise<void>
  /** Queued in arrival order. */
  deliverSignal(id: string, signal: string, payload: unknown): Promise<void>
  /** Removes and returns the earliest queued signal whose name is in `accepted`. */
  takeSignal(id: string, accepted: readonly string[]): Promise<QueuedSignal | undefined>
  /** Ids of waiting instances whose signal deadline or timer wake time is at or before `nowEpochMillis`. */
  dueInstances(nowEpochMillis: number): Promise<readonly string[]>
}
