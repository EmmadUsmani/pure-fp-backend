import { Cron, Result } from "effect"
import type { Workflow } from "../../core/workflow/index.ts"
import { pollingLoop } from "./pollingLoop.ts"
import type { WorkflowStore } from "./workflowStore.ts"

/** The moment a schedule fired for: the workflow's logical date, whenever the scheduler actually got to it. */
export type Tick = { readonly epochMillis: number; readonly iso: string }

export type Schedule = {
  /** Names the schedule's cursor and prefixes its instance ids: `${name}:${iso}`. */
  readonly name: string
  /** A 5- or 6-field cron expression (a 6-field one starts with seconds). */
  readonly cron: string
  /** The zone the expression is read in. Defaults to `UTC`, so the ticks do not depend on the host. */
  readonly timeZone?: string
  readonly workflow: Workflow<never, unknown>
  /** The input of the run for `tick`; derive anything date-dependent from it, never from the clock. */
  readonly input: (tick: Tick) => unknown
}

/** Types a schedule's `input` against its workflow's input, then erases the type so schedules of different workflows share a list. */
export const defineSchedule = <I>(schedule: {
  readonly name: string
  readonly cron: string
  readonly timeZone?: string
  readonly workflow: Workflow<I, unknown>
  readonly input: (tick: Tick) => I
}): Schedule => schedule

export type SchedulerOptions = {
  readonly store: WorkflowStore
  readonly schedules: readonly Schedule[]
  /** Epoch milliseconds. Defaults to the system clock. */
  readonly clock?: () => number
  /** The most ticks one `runOnce` starts per schedule; the rest follow on the next one. Default 100. */
  readonly catchUpLimit?: number
  /** How long `start` sleeps between passes. Default 1 000. */
  readonly pollMillis?: number
  /** Where operational messages go. Defaults to `console.warn`. */
  readonly log?: (message: string) => void
}

export type Scheduler = {
  /** Starts the instance of every tick that has come due since each schedule last fired; resolves to how many it started. */
  runOnce(): Promise<number>
  /** Runs `runOnce` in a loop in the background. Resolves once the loop is running. */
  start(): Promise<void>
  /** Stops the loop and waits for the pass in flight. */
  stop(): Promise<void>
}

const defaults = { catchUpLimit: 100, pollMillis: 1_000 }

const parse = ({ name, cron, timeZone = "UTC" }: Schedule): Cron.Cron => {
  const parsed = Cron.parse(cron, timeZone)
  if (Result.isFailure(parsed)) throw new Error(`schedule ${name}: ${parsed.failure.message}`)
  return parsed.success
}

/** The ticks in `(afterEpochMillis, untilEpochMillis]`, oldest first, at most `limit` of them. */
const ticksBetween = (cron: Cron.Cron, afterEpochMillis: number, untilEpochMillis: number, limit: number): readonly Tick[] => {
  const ticks: Tick[] = []
  for (
    let tick = Cron.next(cron, afterEpochMillis);
    tick.getTime() <= untilEpochMillis && ticks.length < limit;
    tick = Cron.next(cron, tick)
  ) {
    ticks.push({ epochMillis: tick.getTime(), iso: tick.toISOString() })
  }
  return ticks
}

/**
 * Starts a workflow on a cron schedule. Each tick becomes one instance with the id `${name}:${iso}`, created
 * idempotently, so a tick fires once however many schedulers run and however often one crashes and retries. The
 * schedule's cursor (the last tick fired) moves with compare-and-set after the instances exist.
 *
 * The first pass over a schedule only sets its cursor to now: a new deployment does not backfill the past. After
 * downtime the missed ticks are all started, `catchUpLimit` at a time, each with its own logical date.
 */
export const createScheduler = (options: SchedulerOptions): Scheduler => {
  const { store } = options
  const clock = options.clock ?? Date.now
  const catchUpLimit = options.catchUpLimit ?? defaults.catchUpLimit
  const pollMillis = options.pollMillis ?? defaults.pollMillis
  const log = options.log ?? ((message: string) => console.warn(message))
  const parsed = options.schedules.map((schedule) => ({ schedule, cron: parse(schedule) }))

  const startTick = async (schedule: Schedule, tick: Tick): Promise<number> => {
    const { workflow } = schedule
    const { created } = await store.create({
      id: `${schedule.name}:${tick.iso}`,
      name: workflow.name,
      version: workflow.version,
      input: schedule.input(tick),
    })
    return created ? 1 : 0
  }

  const fire = async (entry: (typeof parsed)[number], now: number): Promise<number> => {
    const { schedule, cron } = entry
    const cursor = await store.scheduleCursor(schedule.name)
    if (cursor === undefined) {
      await store.advanceSchedule(schedule.name, undefined, now)
      return 0
    }
    const due = ticksBetween(cron, cursor, now, catchUpLimit + 1)
    const ticks = due.slice(0, catchUpLimit)
    const last = ticks.at(-1)
    if (last === undefined) return 0
    if (due.length > ticks.length) log(`schedule ${schedule.name}: more than ${catchUpLimit} ticks are due; the rest follow on the next pass`)
    const started = await ticks.reduce(async (total, tick) => (await total) + (await startTick(schedule, tick)), Promise.resolve(0))
    await store.advanceSchedule(schedule.name, cursor, last.epochMillis)
    return started
  }

  const runOnce = async (): Promise<number> => {
    const now = clock()
    return parsed.reduce(async (total, entry) => (await total) + (await fire(entry, now)), Promise.resolve(0))
  }

  const loop = pollingLoop(runOnce, pollMillis, log)

  return { runOnce, start: loop.start, stop: loop.stop }
}
