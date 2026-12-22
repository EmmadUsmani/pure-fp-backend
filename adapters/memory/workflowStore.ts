import { identityCodec, type PayloadCodec } from "../../app/runtime/codec.ts"
import { err, ok } from "../../core/result.ts"
import type { HistoryEntry } from "../../core/workflow/index.ts"
import type {
  Lease,
  QueuedSignal,
  StatusPatch,
  Waiting,
  WorkflowInstance,
  WorkflowStore,
} from "../../app/runtime/workflowStore.ts"

export type MemoryWorkflowStore = WorkflowStore & {
  /** Test hook: the next `append` rejects without recording anything, like a crash between doing a step and recording it. */
  failNextAppend(): void
  /** Test hook: what an earlier run recorded, as `load` would have returned it before `continueAsNew`. */
  archivedHistory(id: string, runNumber: number): readonly HistoryEntry[] | undefined
  /** Test hook: every payload as stored, i.e. after the codec. */
  stored(): unknown
}

type Identity = {
  readonly id: string
  readonly name: string
  readonly version: number
  readonly input: unknown
  readonly parentId?: string
  readonly runNumber: number
}

/** Payloads in `input`, `output`, `history` and `signals` are kept as the codec encoded them. */
type StoredInstance = {
  readonly identity: Identity
  readonly state: StatusPatch
  readonly lease: Lease | undefined
  readonly history: readonly HistoryEntry[]
  readonly signals: readonly QueuedSignal[]
  readonly archived: ReadonlyMap<number, readonly HistoryEntry[]>
}

const dueAt = (waiting: Waiting): number | undefined =>
  waiting.kind === "timer" ? waiting.wakeAtEpochMillis : waiting.deadlineEpochMillis

const hasQueuedSignal = ({ state, signals }: StoredInstance): boolean => {
  const { waiting } = state
  return waiting?.kind === "signal" && signals.some(({ signal }) => waiting.signals.includes(signal))
}

const needsWork = (record: StoredInstance, nowEpochMillis: number): boolean => {
  const { status, waiting } = record.state
  if (status === "running") return true
  if (status !== "waiting" || waiting === undefined) return false
  const due = dueAt(waiting)
  return (due !== undefined && due <= nowEpochMillis) || hasQueuedSignal(record)
}

const isLeased = ({ lease }: StoredInstance, nowEpochMillis: number): boolean =>
  lease !== undefined && lease.untilEpochMillis > nowEpochMillis

export const memoryWorkflowStore = ({ codec = identityCodec }: { readonly codec?: PayloadCodec } = {}): MemoryWorkflowStore => {
  const records = new Map<string, StoredInstance>()
  const cursors = new Map<string, number>()
  const faults = { failNextAppend: false }

  const encodeEntry = ({ path, request, result }: HistoryEntry): HistoryEntry => ({
    path,
    request: codec.encode(request) as HistoryEntry["request"],
    result: codec.encode(result),
  })
  const decodeEntry = ({ path, request, result }: HistoryEntry): HistoryEntry => ({
    path,
    request: codec.decode(request) as HistoryEntry["request"],
    result: codec.decode(result),
  })

  const decodeInstance = ({ identity, state, lease }: StoredInstance): WorkflowInstance => ({
    ...identity,
    input: codec.decode(identity.input),
    ...state,
    ...(state.output === undefined ? {} : { output: codec.decode(state.output) }),
    ...(lease === undefined ? {} : { lease }),
  })

  const update = (id: string, change: (record: StoredInstance) => StoredInstance): void => {
    const record = records.get(id)
    if (record !== undefined) records.set(id, change(record))
  }

  const appendEntry = (id: string, entry: HistoryEntry, expectedLength: number): boolean => {
    const record = records.get(id)
    if (record === undefined || record.history.length !== expectedLength) return false
    records.set(id, { ...record, history: [...record.history, encodeEntry(entry)] })
    return true
  }

  return {
    create: async ({ id, name, version, input, parentId }) => {
      if (records.has(id)) return { created: false }
      records.set(id, {
        identity: { id, name, version, input: codec.encode(input), runNumber: 1, ...(parentId === undefined ? {} : { parentId }) },
        state: { status: "running" },
        lease: undefined,
        history: [],
        signals: [],
        archived: new Map(),
      })
      return { created: true }
    },
    load: async (id) => {
      const record = records.get(id)
      return record === undefined ? undefined : { instance: decodeInstance(record), history: record.history.map(decodeEntry) }
    },
    append: async (id, entry, expectedLength) => {
      if (faults.failNextAppend) {
        faults.failNextAppend = false
        throw new Error("simulated crash before the step was recorded")
      }
      return appendEntry(id, entry, expectedLength) ? ok(undefined) : err({ tag: "HistoryConflict" })
    },
    appendSignal: async (id, request, path, accepted, expectedLength) => {
      const record = records.get(id)
      const taken = record?.signals.find(({ signal }) => accepted.includes(signal))
      if (record === undefined || taken === undefined) return err({ tag: "NoSignal" })
      const queued = { signal: taken.signal, payload: codec.decode(taken.payload) }
      if (!appendEntry(id, { path, request, result: ok(queued) }, expectedLength)) return err({ tag: "HistoryConflict" })
      update(id, (current) => ({ ...current, signals: current.signals.filter((signal) => signal !== taken) }))
      return ok(queued)
    },
    setStatus: async (id, { status, waiting, output, error }) => {
      update(id, (record) => ({
        ...record,
        state: {
          status,
          ...(waiting === undefined ? {} : { waiting }),
          ...(output === undefined ? {} : { output: codec.encode(output) }),
          ...(error === undefined ? {} : { error }),
        },
      }))
    },
    deliverSignal: async (id, signal, payload) => {
      update(id, (record) => ({ ...record, signals: [...record.signals, { signal, payload: codec.encode(payload) }] }))
    },
    claim: async (owner, nowEpochMillis, leaseMillis, limit) => {
      const claimed = [...records.values()]
        .filter((record) => needsWork(record, nowEpochMillis) && !isLeased(record, nowEpochMillis))
        .slice(0, limit)
      for (const { identity } of claimed) {
        update(identity.id, (record) => ({ ...record, lease: { owner, untilEpochMillis: nowEpochMillis + leaseMillis } }))
      }
      return claimed.map(({ identity }) => identity.id)
    },
    renew: async (id, owner, nowEpochMillis, leaseMillis) => {
      const held = records.get(id)?.lease?.owner === owner
      if (held) update(id, (record) => ({ ...record, lease: { owner, untilEpochMillis: nowEpochMillis + leaseMillis } }))
      return held
    },
    release: async (id, owner) => {
      if (records.get(id)?.lease?.owner === owner) update(id, (record) => ({ ...record, lease: undefined }))
    },
    continueAsNew: async (id, { input, version }) => {
      update(id, (record) => ({
        ...record,
        identity: {
          ...record.identity,
          input: codec.encode(input),
          version,
          runNumber: record.identity.runNumber + 1,
        },
        state: { status: "running" },
        history: [],
        archived: new Map([...record.archived, [record.identity.runNumber, record.history]]),
      }))
    },
    scheduleCursor: async (name) => cursors.get(name),
    advanceSchedule: async (name, fromEpochMillis, toEpochMillis) => {
      if (cursors.get(name) !== fromEpochMillis) return false
      cursors.set(name, toEpochMillis)
      return true
    },
    failNextAppend: () => {
      faults.failNextAppend = true
    },
    archivedHistory: (id, runNumber) => records.get(id)?.archived.get(runNumber)?.map(decodeEntry),
    stored: () => ({
      instances: [...records.values()].map((record) => ({ ...record, archived: [...record.archived] })),
      schedules: [...cursors],
    }),
  }
}
