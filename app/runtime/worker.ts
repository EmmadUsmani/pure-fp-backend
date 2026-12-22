import { randomUUID } from "node:crypto"
import { Effect } from "effect"
import type { Workflow } from "../../core/workflow/index.ts"
import { createAdvance, replayEveryStepByDefault, type Advanced } from "./advance.ts"
import type { Handlers } from "./handler.ts"
import { pollingLoop } from "./pollingLoop.ts"
import type { RetryPolicies } from "./policy.ts"
import type { WorkflowStore } from "./workflowStore.ts"

export type WorkerOptions = {
  /** Every version of every workflow this process can run. An instance stays on the version it started with. */
  readonly workflows: readonly Workflow[]
  readonly store: WorkflowStore
  readonly handlers: Handlers
  readonly policies?: RetryPolicies
  /** Names this worker's leases. Defaults to a random id. */
  readonly owner?: string
  /** How long a claim lasts without renewal; a worker that dies loses its instances this long afterwards. Default 30 000. */
  readonly leaseMillis?: number
  /** How long `start` sleeps when there was nothing to do. Default 500. */
  readonly pollMillis?: number
  /** The most instances one `runOnce` claims. Default 10. */
  readonly batch?: number
  /** Epoch milliseconds, for leases, `Now`, deadlines and wake times. Defaults to the system clock. */
  readonly clock?: () => number
  /** Replay the history before every step instead of resuming the live workflow. Defaults to `PFB_REPLAY_EVERY_STEP=1`. */
  readonly replayEveryStep?: boolean
  /** Where operational messages go (instances left alone, crashes). Defaults to `console.warn`. */
  readonly log?: (message: string) => void
}

export type DurableWorker = {
  /** Claims a batch of instances that need work and advances each as far as it goes; resolves to how many it advanced. */
  runOnce(): Promise<number>
  /** Runs `runOnce` in a loop in the background, sleeping `pollMillis` when idle. Resolves once the loop is running. */
  start(): Promise<void>
  /** Stops the loop and waits for the instances in flight to be released. */
  stop(): Promise<void>
  /** Creates the instance (idempotent by `workflowId`) and nothing more: a worker's `runOnce` picks it up. */
  startWorkflow<I, O>(workflow: Workflow<I, O>, input: I, options: { readonly workflowId: string }): Promise<void>
  /** Queues the signal; a worker's `runOnce` wakes the instance when it is waiting for it. */
  signal(id: string, name: string, payload: unknown): Promise<void>
}

const defaults = { leaseMillis: 30_000, pollMillis: 500, batch: 10 }

const messageOf = (thrown: unknown): string => (thrown instanceof Error ? thrown.message : String(thrown))

/**
 * A worker that runs durable instances for as long as it holds their leases. It claims instances, keeps each
 * one's workflow in memory while it advances it (replaying from the store only when it picks the instance up),
 * renews the lease while a step runs long, and releases the instance when it parks, finishes or fails. Several
 * workers may share a store: leases keep them off each other's instances, and history appends are compare-and-set,
 * so a worker that outlives its lease cannot record a step twice.
 *
 * An instance whose workflow version this worker does not have is released untouched, for a worker that does
 * (deploy the new version alongside the old one, and drain). Such instances are claimed again on every poll.
 */
export const createWorker = (options: WorkerOptions): DurableWorker => {
  const { store } = options
  const owner = options.owner ?? randomUUID()
  const leaseMillis = options.leaseMillis ?? defaults.leaseMillis
  const pollMillis = options.pollMillis ?? defaults.pollMillis
  const batch = options.batch ?? defaults.batch
  const clock = options.clock ?? Date.now
  const log = options.log ?? ((message: string) => console.warn(message))
  const advance = createAdvance({
    workflows: options.workflows,
    store,
    handlers: options.handlers,
    policies: options.policies,
    replayEveryStep: options.replayEveryStep ?? replayEveryStepByDefault(),
    onUnregistered: "leave",
    log,
  })

  /** Advances one claimed instance, renewing its lease on the way, and always gives the lease back. */
  const advanceClaimed = async (id: string): Promise<Advanced> => {
    const lease = { held: true }
    const renewal = setInterval(
      () => {
        store.renew(id, owner, clock(), leaseMillis).then(
          (held) => {
            lease.held = held
          },
          (thrown: unknown) => log(`renewing the lease on ${id} failed: ${messageOf(thrown)}`),
        )
      },
      Math.max(Math.floor(leaseMillis / 3), 1),
    )
    try {
      return await Effect.runPromise(advance(id, { now: clock, holdsLease: () => lease.held }))
    } finally {
      clearInterval(renewal)
      await store.release(id, owner).catch((thrown: unknown) => log(`releasing ${id} failed: ${messageOf(thrown)}`))
    }
  }

  const runOnce = async (): Promise<number> => {
    const claimed = await store.claim(owner, clock(), leaseMillis, batch)
    const outcomes = await Promise.all(claimed.map(advanceClaimed))
    return outcomes.filter((outcome) => outcome === "advanced").length
  }

  const loop = pollingLoop(runOnce, pollMillis, log)

  return {
    runOnce,
    start: loop.start,
    stop: loop.stop,
    startWorkflow: async (workflow, input, { workflowId }) => {
      await store.create({ id: workflowId, name: workflow.name, version: workflow.version, input })
    },
    signal: (id, name, payload) => store.deliverSignal(id, name, payload),
  }
}
