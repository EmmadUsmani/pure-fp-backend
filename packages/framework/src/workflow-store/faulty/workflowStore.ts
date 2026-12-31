import type { WorkflowStore } from "../../runtime/index.ts"
import { chooseFault, injectedFault, type FaultOptions } from "../../testing/faults/fault.ts"

export type StoreMethod = keyof WorkflowStore

/** Runs `call`, the real store method, however the interceptor decides: before it, after it, instead of it or not at all. */
export type Intercept = <A>(method: StoreMethod, call: () => Promise<A>) => Promise<A>

/** The same store, with every method routed through `intercept`. */
export const interceptStore = (store: WorkflowStore, intercept: Intercept): WorkflowStore => {
  const through =
    <K extends StoreMethod>(method: K): WorkflowStore[K] =>
    ((...args: never[]) => intercept(method, () => (store[method] as (...parameters: never[]) => Promise<unknown>)(...args))) as WorkflowStore[K]
  return {
    create: through("create"),
    load: through("load"),
    append: through("append"),
    appendSignal: through("appendSignal"),
    setStatus: through("setStatus"),
    deliverSignal: through("deliverSignal"),
    claim: through("claim"),
    renew: through("renew"),
    release: through("release"),
    continueAsNew: through("continueAsNew"),
    list: through("list"),
    scheduleCursor: through("scheduleCursor"),
    advanceSchedule: through("advanceSchedule"),
  }
}

/**
 * The workflow store with faults per method: a rejected `append` before its effect re-runs the step on the next claim, one
 * rejected after it leaves the step recorded for a worker that never heard; a rejected `release` leaves the lease to expire.
 * `conflict` does not apply to a store (the store answers `HistoryConflict` itself) and passes.
 */
export const faultyWorkflowStore = (store: WorkflowStore, options: FaultOptions): WorkflowStore =>
  interceptStore(store, async (method, call) => {
    const kind = chooseFault(method, options)
    if (kind !== "pass" && kind !== "conflict") options.onFault?.(method, kind)
    switch (kind) {
      case "rejectBefore":
        throw injectedFault(kind, method)
      case "rejectAfter":
        await call()
        throw injectedFault(kind, method)
      case "stall":
        options.stall?.()
        return call()
      case "conflict":
      case "pass":
        return call()
    }
  })
