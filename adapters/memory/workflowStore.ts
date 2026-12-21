import { err, ok } from "../../core/result.ts"
import type { HistoryEntry } from "../../core/workflow/index.ts"
import type {
  QueuedSignal,
  Waiting,
  WorkflowInstance,
  WorkflowStore,
} from "../../app/runtime/workflowStore.ts"

export type MemoryWorkflowStore = WorkflowStore & {
  /** Test hook: the next `append` rejects without recording anything, like a crash between doing a step and recording it. */
  failNextAppend(): void
}

type StoredInstance = {
  readonly instance: WorkflowInstance
  readonly history: readonly HistoryEntry[]
  readonly signals: readonly QueuedSignal[]
}

const isDue = (waiting: Waiting | undefined, nowEpochMillis: number): boolean => {
  if (waiting === undefined) return false
  const dueAt = waiting.kind === "timer" ? waiting.wakeAtEpochMillis : waiting.deadlineEpochMillis
  return dueAt !== undefined && dueAt <= nowEpochMillis
}

export const memoryWorkflowStore = (): MemoryWorkflowStore => {
  const records = new Map<string, StoredInstance>()
  const faults = { failNextAppend: false }

  const update = (id: string, change: (record: StoredInstance) => StoredInstance): void => {
    const record = records.get(id)
    if (record !== undefined) records.set(id, change(record))
  }

  return {
    create: async ({ id, name, version, input }) => {
      if (records.has(id)) return { created: false }
      records.set(id, { instance: { id, name, version, input, status: "running" }, history: [], signals: [] })
      return { created: true }
    },
    load: async (id) => {
      const record = records.get(id)
      return record === undefined ? undefined : { instance: record.instance, history: record.history }
    },
    append: async (id, entry, expectedLength) => {
      if (faults.failNextAppend) {
        faults.failNextAppend = false
        throw new Error("simulated crash before the step was recorded")
      }
      const record = records.get(id)
      if (record === undefined || record.history.length !== expectedLength) return err({ tag: "HistoryConflict" })
      records.set(id, { ...record, history: [...record.history, entry] })
      return ok(undefined)
    },
    setStatus: async (id, patch) => {
      update(id, (record) => {
        const { name, version, input } = record.instance
        return { ...record, instance: { id, name, version, input, ...patch } }
      })
    },
    deliverSignal: async (id, signal, payload) => {
      update(id, (record) => ({ ...record, signals: [...record.signals, { signal, payload }] }))
    },
    takeSignal: async (id, accepted) => {
      const record = records.get(id)
      const taken = record?.signals.find(({ signal }) => accepted.includes(signal))
      if (record === undefined || taken === undefined) return undefined
      records.set(id, { ...record, signals: record.signals.filter((queued) => queued !== taken) })
      return taken
    },
    dueInstances: async (nowEpochMillis) =>
      [...records.values()]
        .filter(({ instance }) => instance.status === "waiting" && isDue(instance.waiting, nowEpochMillis))
        .map(({ instance }) => instance.id),
    failNextAppend: () => {
      faults.failNextAppend = true
    },
  }
}
