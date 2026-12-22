import { actors, runWorker, sendCancellation, sendPlacement, sendWebhook } from "./actors.ts"
import { invariants, takeSnapshot } from "./invariants.ts"
import { createWorld, type Without, type World } from "./world.ts"

export type SimulationOptions = {
  readonly seed: number
  /** Ticks of the faulted run before the system is left to settle. Default 200. */
  readonly ticks?: number
  /** Rounds the faultless settling phase may take before the run is declared stuck. Default 40. */
  readonly settleRounds?: number
  /** Switches off one kind of trouble: a negative control, or a way to narrow a failure down. */
  readonly without?: readonly Without[]
}

export type SimulationSummary = {
  readonly orders: number
  readonly paid: number
  readonly cancelled: Readonly<Record<string, number>>
  readonly charges: number
  readonly refunds: number
  readonly events: number
  readonly published: number
}

export type SimulationResult = {
  readonly seed: number
  /** Every step of the run, in order: the same seed gives the same trace, line for line. */
  readonly trace: readonly string[]
  readonly summary: SimulationSummary
}

/** An invariant was broken. `trace` is the whole run; the message carries the end of it. */
export class SimulationFailure extends Error {
  readonly seed: number
  readonly tick: number
  readonly invariant: string
  readonly trace: readonly string[]

  constructor(seed: number, tick: number, invariant: string, detail: string, trace: readonly string[]) {
    super(`seed ${seed}, tick ${tick}: "${invariant}" violated: ${detail}\n--- the last steps ---\n${trace.slice(-25).join("\n")}`)
    this.name = "SimulationFailure"
    this.seed = seed
    this.tick = tick
    this.invariant = invariant
    this.trace = trace
  }
}

const verify = async (world: World, phase: "always" | "finished"): Promise<void> => {
  const snapshot = await takeSnapshot(world)
  const broken = invariants
    .filter(({ holds }) => holds === "always" || phase === "finished")
    .map(({ name, check }) => ({ name, detail: check(snapshot) }))
    .find(({ detail }) => detail !== undefined)
  if (broken?.detail !== undefined) {
    const tick = world.tick.current
    world.trace.add(`  VIOLATION ${broken.name}: ${broken.detail}`)
    throw new SimulationFailure(world.seed, tick, broken.name, broken.detail, world.trace.entries())
  }
}

/** Everything the clients still owe, with faults off: placements and messages are retried until they are accepted. */
const settleClients = async (world: World): Promise<void> => {
  for (const placement of world.placements.filter(({ orderId }) => orderId === undefined)) await sendPlacement(world, placement)
  for (const message of world.webhooks.filter(({ delivered }) => !delivered)) await sendWebhook(world, message)
  for (const message of world.cancellations.filter(({ delivered }) => !delivered)) await sendCancellation(world, message)
}

const settled = async (world: World): Promise<boolean> => {
  const snapshot = await takeSnapshot(world)
  return (
    snapshot.unfinishedClientWork === 0 &&
    [...snapshot.checkouts.values()].every((run) => run?.instance.status === "completed" || run?.instance.status === "failed") &&
    world.relay.unsent().length === 0 &&
    world.consumer.position() === world.bus.published().length
  )
}

/** Faults off: workers, relay and consumer run, and time passes, until nothing is left to do or the budget runs out. */
const settle = async (world: World, rounds: number): Promise<void> => {
  world.faults.enabled = false
  world.workers.forEach((slot) => slot.crash.revive())
  for (const round of Array.from({ length: rounds }, (_, index) => index + 1)) {
    world.tick.current += 1
    world.trace.add(`s${round} settle`)
    await settleClients(world)
    for (const slot of world.workers) await runWorker(world, slot)
    while ((await world.relay.runOnce()) > 0) continue
    while (await world.consumer.step()) world.trace.add(`  consumer applied up to ${world.consumer.position()}`)
    await verify(world, "always")
    if (await settled(world)) return
    const millis = round % 3 === 0 ? 31 * 60_000 : world.leaseMillis + 1
    world.clock.advance(millis)
    world.trace.add(`  +${millis} ms`)
  }
  const detail = `still not quiet after ${rounds} rounds`
  world.trace.add(`  VIOLATION liveness: ${detail}`)
  throw new SimulationFailure(world.seed, world.tick.current, "everything quiesces within the budget", detail, world.trace.entries())
}

const summarize = async (world: World): Promise<SimulationSummary> => {
  const { orders } = await takeSnapshot(world)
  const all = [...orders.values()]
  const cancelled = Object.fromEntries(
    [...Map.groupBy(all.flatMap((order) => (order.status === "cancelled" ? [order.reason] : [])), (reason) => reason)].map(([reason, group]) => [reason, group.length]),
  )
  return {
    orders: orders.size,
    paid: all.filter(({ status }) => status === "paid").length,
    cancelled,
    charges: world.provider.charges().length,
    refunds: world.provider.refunds().length,
    events: world.relay.rows().length,
    published: world.bus.published().length,
  }
}

/**
 * Runs the whole system under one seed: actors chosen by the generator act in turn, faults land on the adapters, the
 * workers may die, and every invariant is checked after every tick; then faults stop and the system must settle.
 * Throws `SimulationFailure` for the first violation; otherwise resolves to the trace and a summary.
 */
export const runSimulation = async ({ seed, ticks = 200, settleRounds = 40, without }: SimulationOptions): Promise<SimulationResult> => {
  const world = createWorld({ seed, ...(without === undefined ? {} : { without }) })
  for (const tick of Array.from({ length: ticks }, (_, index) => index + 1)) {
    world.tick.current = tick
    const actor = world.random.weighted(actors.map((candidate) => [candidate, candidate.weight] as const))
    world.trace.add(`t${tick} ${actor.name}`)
    await actor.act(world)
    await verify(world, "always")
  }
  await settle(world, settleRounds)
  await verify(world, "finished")
  const summary = await summarize(world)
  world.trace.add(`done ${JSON.stringify(summary)}`)
  return { seed, trace: world.trace.entries(), summary }
}
