/**
 * Two durable workers and one workflow instance, as a protocol. The model is abstract: it does not import the worker,
 * it mirrors the steps `runOnce` and `advance` take against the workflow store.
 *
 * A worker claims an instance when its lease is free or has run out, replays the history into a cache (sticky
 * execution), then for each step performs the effect, appends the result and carries on from its cache. It renews
 * the lease on a timer and gives it up when it stops. The store appends only when the history still has the length
 * the worker saw (compare-and-set). The lease keeps workers off each other's instances; it cannot make a worker that
 * outlived it stop in the middle of a step, so the compare-and-set on the history is what keeps the history right.
 *
 * The workflow has three steps. Step `n` is the step recorded at history length `n`; its effect happens in an
 * external system that deduplicates by the step's idempotency key (`id/n`), as the provider keys and
 * `processed_requests` do. A re-run of a step after a crash, or by a second worker, reaches that system again and
 * is a no-op there.
 *
 * Time is the lease's remaining ticks, so the state stays finite: a lease with 0 ticks left has run out, and a
 * claim, a renewal and an expiry read it the way they would read `lease_until <= now`.
 */

type Worker = "W1" | "W2"
/** `off`: not working on the instance. `run`: advancing it. `stop`: the advance ended (lost lease or race) and gives the lease back. */
type Mode = "off" | "run" | "stop"
type Status = "running" | "completed"

type Local = {
  readonly mode: Mode
  /** The history length this worker believes the store has: where its live generator stands. -1 when it holds nothing. */
  readonly cached: number
  /** The effect of step `cached` ran and its result is not yet recorded. */
  readonly performed: boolean
}

const STEPS = 3
/** How long a fresh or renewed lease lasts, in ticks. */
const LEASE_TICKS = 2
/** Ticks that run out a lease whose worker is still advancing; with no live holder, time passes freely. */
const SLOW_TICK_BUDGET = 3
/** Process deaths allowed in a run. */
const CRASH_BUDGET = 2

const idle: Local = { mode: "off", cached: -1, performed: false }

/** The store: the history (the step each entry records), the status and the lease. */
let history: number[] = []
let status: Status = "running"
let leaseOwner: Worker | "none" = "none"
let leaseTicks = 0

let local: Record<Worker, Local> = { W1: idle, W2: idle }

/** The external system. `attempts` counts every time a step's effect reached it; `applied` counts the times it took effect. */
let attempts: number[] = [0, 0, 0]
let applied: number[] = [0, 0, 0]

let slowTicks = 0
let crashes = 0

const withLocal = (worker: Worker, next: Local): Record<Worker, Local> => ({ ...local, [worker]: next })

const bump = (counts: number[], step: number): number[] => counts.map((count, index) => (index === step ? count + 1 : count))

const leaseHasRunOut = () => leaseOwner === "none" || leaseTicks === 0

/**
 * The worker claims the instance: no live lease on it, and work to do. It owns the lease and rebuilds its cache from the history.
 * @fair
 */
export const claim = (worker: Worker) => {
  if (local[worker].mode !== "off" || status !== "running" || !leaseHasRunOut()) return
  leaseOwner = worker
  leaseTicks = LEASE_TICKS
  local = withLocal(worker, { mode: "run", cached: history.length, performed: false })
}

/**
 * The worker runs the effect of the step it stands at. It does not look at the lease again: a worker whose lease ran
 * out, or was taken over, since its last renewal can still get here, and the external system sees the call.
 * @fair
 */
export const performStep = (worker: Worker) => {
  const { mode, cached, performed } = local[worker]
  if (mode !== "run" || performed || cached >= STEPS) return
  attempts = bump(attempts, cached)
  applied = applied[cached] === 0 ? bump(applied, cached) : applied
  local = withLocal(worker, { mode, cached, performed: true })
}

/**
 * The worker records the step's result. The store appends only when the history is still as long as the worker's
 * cache; otherwise another worker got there first, and this advance ends.
 * @fair
 */
export const appendResult = (worker: Worker) => {
  const { mode, cached, performed } = local[worker]
  if (mode !== "run" || !performed) return
  if (history.length === cached) {
    history = [...history, cached]
    local = withLocal(worker, { mode, cached: cached + 1, performed: false })
  } else {
    local = withLocal(worker, { mode: "stop", cached: -1, performed: false })
  }
}

/**
 * The worker has recorded every step: it marks the instance completed. It knows it holds the lease only from its last
 * renewal, so the store does not check.
 * @fair
 */
export const complete = (worker: Worker) => {
  const { mode, cached } = local[worker]
  if (mode !== "run" || cached < STEPS) return
  status = "completed"
}

/**
 * The renewal timer fires. The store renews when this worker is still the lease's owner, even if the lease ran out
 * and nobody took it; otherwise the worker learns it lost the lease and stops.
 */
export const renew = (worker: Worker) => {
  const { mode } = local[worker]
  if (mode !== "run") return
  if (leaseOwner === worker) {
    leaseTicks = LEASE_TICKS
  } else {
    local = withLocal(worker, { mode: "stop", cached: -1, performed: false })
  }
}

/**
 * The worker gives the lease back when it stopped, or when the instance is completed. The store clears the lease only
 * if this worker still owns it.
 * @fair
 */
export const release = (worker: Worker) => {
  const { mode } = local[worker]
  if (mode === "off" || (mode === "run" && status !== "completed")) return
  if (leaseOwner === worker) {
    leaseOwner = "none"
    leaseTicks = 0
  }
  local = withLocal(worker, idle)
}

/** The process dies: everything it held in memory is gone, the store keeps the lease until it runs out. */
export const crash = (worker: Worker) => {
  if (local[worker].mode === "off" || crashes >= CRASH_BUDGET) return
  crashes = crashes + 1
  local = withLocal(worker, idle)
}

/**
 * One tick passes. While a live worker owns the lease its expiry is the adversary and spends the budget, so a lease
 * can run out under a worker that is still advancing; when nobody who could renew it owns it, time passes freely.
 * @fair
 */
export const tick = () => {
  if (leaseTicks === 0) return
  const ownerIsAdvancing = leaseOwner !== "none" && local[leaseOwner].mode !== "off"
  if (ownerIsAdvancing) {
    if (slowTicks >= SLOW_TICK_BUDGET) return
    slowTicks = slowTicks + 1
  }
  leaseTicks = leaseTicks - 1
}

const stepsInOrder = (steps: readonly number[]) => steps.every((step, position) => step === position)

/** The history records step 0, 1, 2 in order, each once: no gap and no duplicate, whoever appended. */
export const historyHasNoGapsOrDuplicates = () => stepsInOrder(history)

/** The external system takes each step's effect at most once, because it deduplicates by the step's key. */
export const effectsAppliedOnce = () => applied.every((count) => count <= 1)

/** A recorded step has its effect in the external system: the effect comes before the record. */
export const recordedMeansApplied = () => history.every((step) => applied[step] === 1)

/** A completed instance has all its steps recorded and applied exactly once. */
export const completedMeansAllSteps = () =>
  status !== "completed" || (history.length === STEPS && applied.every((count) => count === 1))

/** The instance completes, whatever the crashes and expired leases (with claim, perform, append, complete, release and tick fair). @eventually */
export const instanceCompletes = () => status === "completed"
