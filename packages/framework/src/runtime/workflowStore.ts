import type { History, HistoryEntry, Request, Result } from "../core/index.pure.ts"

export type InstanceStatus = "running" | "waiting" | "completed" | "failed"

/** What a parked instance is waiting for. */
export type Waiting =
  | { readonly kind: "signal"; readonly signals: readonly string[]; readonly deadlineEpochMillis?: number }
  | { readonly kind: "timer"; readonly wakeAtEpochMillis: number }

export type Lease = { readonly owner: string; readonly untilEpochMillis: number }

export type WorkflowInstance = {
  readonly id: string
  readonly name: string
  readonly version: number
  readonly input: unknown
  readonly status: InstanceStatus
  readonly waiting?: Waiting
  readonly output?: unknown
  readonly error?: string
  readonly parentId?: string
  /** 1 for the first run; `continueAsNew` starts the next. `load` returns the history of this run only. */
  readonly runNumber: number
  /** The worker that last claimed the instance, and when that claim runs out. */
  readonly lease?: Lease
}

/** The state `setStatus` writes; `waiting`, `output` and `error` are replaced, so leaving one out clears it. */
export type StatusPatch = {
  readonly status: InstanceStatus
  readonly waiting?: Waiting
  readonly output?: unknown
  readonly error?: string
}

export type NewInstance = {
  readonly id: string
  readonly name: string
  readonly version: number
  readonly input: unknown
  readonly parentId?: string
}

/** One instance as a listing shows it: no input, output or history, only how far it got. */
export type InstanceSummary = {
  readonly id: string
  readonly name: string
  readonly version: number
  readonly status: InstanceStatus
  readonly runNumber: number
  /** When the instance last changed state: created, claimed, given a status or continued as new. */
  readonly updatedAtEpochMillis: number
  /** Entries in the current run's history. */
  readonly historyLength: number
  readonly waiting?: Waiting
  readonly error?: string
  readonly parentId?: string
}

/** Which instances to list, at most `limit` of them; `cursor` is the `nextCursor` of the previous page. */
export type InstanceQuery = {
  readonly status?: InstanceStatus
  /** Exact workflow name. */
  readonly name?: string
  readonly idPrefix?: string
  readonly limit: number
  readonly cursor?: string
}

export type InstancePage = {
  readonly instances: readonly InstanceSummary[]
  /** Present when more instances match; pass it back as `cursor` for the next page. */
  readonly nextCursor?: string
}

export type HistoryConflict = { readonly tag: "HistoryConflict" }

/** No queued signal was named in `accepted`. */
export type NoSignal = { readonly tag: "NoSignal" }

export type QueuedSignal = { readonly signal: string; readonly payload: unknown }

/**
 * Where durable workflow instances, their histories, their pending signals and the schedule cursors live.
 * A store never needs to share a database with the application: nothing here takes part in an
 * application transaction.
 */
export interface WorkflowStore {
  /** Idempotent by id: creating an existing id changes nothing and reports `created: false`. */
  create(instance: NewInstance): Promise<{ readonly created: boolean }>
  load(id: string): Promise<{ readonly instance: WorkflowInstance; readonly history: History } | undefined>
  /** Appends only if the current run's history still has `expectedLength` entries; otherwise someone else advanced it. */
  append(id: string, entry: HistoryEntry, expectedLength: number): Promise<Result<HistoryConflict, void>>
  /**
   * Atomically takes the earliest queued signal whose name is in `accepted` and appends
   * `{ path, request, result: ok({ signal, payload }) }`: the signal is consumed if and only if the entry
   * is appended. With no such signal the answer is `NoSignal` (checked before the length), and a stale
   * `expectedLength` leaves the signal queued.
   */
  appendSignal(
    id: string,
    request: Request,
    path: string,
    accepted: readonly string[],
    expectedLength: number,
  ): Promise<Result<HistoryConflict | NoSignal, QueuedSignal>>
  setStatus(id: string, patch: StatusPatch): Promise<void>
  /** Queued in arrival order. Ignored for an unknown id. */
  deliverSignal(id: string, signal: string, payload: unknown): Promise<void>
  /**
   * Leases up to `limit` instances that need work and have no live lease, and returns their ids. An
   * instance needs work when it is running, or waiting with a due deadline or wake time, or waiting for a
   * signal that is queued. A lease is live until `untilEpochMillis`, exclusive.
   */
  claim(owner: string, nowEpochMillis: number, leaseMillis: number, limit: number): Promise<readonly string[]>
  /** Extends the lease `owner` holds; false if it is gone (the instance is unknown or leased by someone else). */
  renew(id: string, owner: string, nowEpochMillis: number, leaseMillis: number): Promise<boolean>
  /** Gives up the lease, if `owner` still holds it. */
  release(id: string, owner: string): Promise<void>
  /**
   * Ends the current run: its history stays behind as run `runNumber`, the instance restarts with an
   * empty history, the new input and version, `runNumber + 1` and status running. Queued signals stay.
   */
  continueAsNew(id: string, next: { readonly input: unknown; readonly version: number }): Promise<void>
  /**
   * The instances that match `query`, most recently updated first (ties by id, descending). Paging is by
   * keyset, so an instance that changes between two pages can be skipped or seen twice, but one that does not
   * change is listed exactly once. A cursor this store did not hand out rejects.
   */
  list(query: InstanceQuery): Promise<InstancePage>
  /** The last tick fired for a cron schedule, if any. */
  scheduleCursor(name: string): Promise<number | undefined>
  /** Compare-and-set: moves the cursor to `toEpochMillis` only if it is still `fromEpochMillis`; false if another worker did. */
  advanceSchedule(name: string, fromEpochMillis: number | undefined, toEpochMillis: number): Promise<boolean>
}
