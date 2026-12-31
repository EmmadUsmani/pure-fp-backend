import { randomUUID } from "node:crypto"
import { Effect, type Tracer } from "effect"
import { Now, ok, type Workflow } from "../core/index.pure.ts"
import { createAdvance, replayEveryStepByDefault, type Advance } from "./advance.ts"
import { combineHandlers, handler, type Handlers } from "./handler.ts"
import type { RetryPolicies } from "./policy.ts"
import type { WorkflowInstance, WorkflowStore } from "./workflowStore.ts"

export type DurableRuntimeOptions = {
  /** Every workflow an instance may be running, resolved by `instance.name` and `instance.version`. */
  readonly workflows: readonly Workflow<never, unknown>[]
  readonly store: WorkflowStore
  readonly handlers: Handlers
  readonly policies?: RetryPolicies
  /** Epoch milliseconds, for `Now` and for deadlines and wake times. Defaults to the system clock. */
  readonly clock?: () => number
  /** Replay the history before every step instead of resuming the live workflow. Defaults to `PFB_REPLAY_EVERY_STEP=1`. */
  readonly replayEveryStep?: boolean
}

/**
 * Runs workflows durably: every step is recorded in the store, and the workflow is replayed from its
 * history whenever it is picked up, so any process can continue an instance where another left off. All methods
 * resolve to the instance as stored afterwards (`undefined` for an unknown id) and never record a step twice.
 */
export type DurableRuntime = {
  /** Creates the instance (idempotent by `workflowId`) and advances it as far as it can go. */
  start<I, O>(workflow: Workflow<I, O>, input: I, options: { readonly workflowId: string }): Promise<WorkflowInstance | undefined>
  /** Queues the signal, then advances the instance. */
  signal(id: string, name: string, payload: unknown): Promise<WorkflowInstance | undefined>
  /** Advances every instance that needs work at `nowEpochMillis` (running, due, or signalled) and is not leased; resolves to their ids. */
  tick(nowEpochMillis?: number): Promise<readonly string[]>
  /** Replays and runs steps until the instance finishes, parks, fails or loses a race with another advance. */
  advance(id: string): Promise<WorkflowInstance | undefined>
}

const leaseMillis = 30_000
const claimLimit = 1_000

const createRuntime = (options: DurableRuntimeOptions, tracer: Tracer.Tracer | undefined): DurableRuntime => {
  const { store } = options
  const owner = randomUUID()
  const clock = options.clock ?? Date.now
  const advanceInstance: Advance = createAdvance({
    workflows: options.workflows,
    store,
    // `Now` reads the runtime's clock even when `tick` runs at another time.
    handlers: combineHandlers(handler(Now, async () => ok({ epochMillis: clock() })), options.handlers),
    policies: options.policies,
    replayEveryStep: options.replayEveryStep ?? replayEveryStepByDefault(),
    // Nothing else runs these instances: an unknown workflow is a failure, not code another process has.
    onUnregistered: "fail",
    log: () => undefined,
  })

  const execute = <A>(effect: Effect.Effect<A>): Promise<A> =>
    Effect.runPromise(tracer === undefined ? effect : Effect.withTracer(effect, tracer))

  const advanceAt = async (id: string, now: () => number): Promise<WorkflowInstance | undefined> => {
    await execute(advanceInstance(id, { now, holdsLease: () => true }))
    return (await store.load(id))?.instance
  }

  return {
    start: async (workflow, input, { workflowId }) => {
      await store.create({ id: workflowId, name: workflow.name, version: workflow.version, input })
      return advanceAt(workflowId, clock)
    },
    signal: async (id, name, payload) => {
      await store.deliverSignal(id, name, payload)
      return advanceAt(id, clock)
    },
    tick: async (nowEpochMillis) => {
      const now = nowEpochMillis === undefined ? clock : () => nowEpochMillis
      const claimed = await store.claim(owner, now(), leaseMillis, claimLimit)
      await Promise.all(
        claimed.map(async (id) => {
          await advanceAt(id, now)
          await store.release(id, owner)
        }),
      )
      return claimed
    },
    advance: (id) => advanceAt(id, clock),
  }
}

/** See `DurableRuntime`. Effect runs the interpreter inside; none of it appears in this signature. */
export const createDurableRuntime = (options: DurableRuntimeOptions): DurableRuntime => createRuntime(options, undefined)

/**
 * `createDurableRuntime` with a caller-supplied Effect tracer, so tests can capture spans.
 * @internal Stripped from the published declarations, so `effect` stays out of the public types.
 */
export const createDurableRuntimeTraced = (options: DurableRuntimeOptions, tracer: Tracer.Tracer): DurableRuntime =>
  createRuntime(options, tracer)
