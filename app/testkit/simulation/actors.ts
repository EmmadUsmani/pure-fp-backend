import { Cents, Quantity, type OrderId } from "../../../core/brand.ts"
import { cancelOrder, placeOrder, type OrderLine } from "../../../core/orders/index.ts"
import { paymentAuthorized } from "../../../core/payments/index.ts"
import type { Result } from "../../../core/result.ts"
import type { Workflow } from "../../../core/workflow/index.ts"
import { runEphemeral, type RunResult } from "../../runtime/index.ts"
import type { Message, Placement, WorkerSlot, World } from "./world.ts"

/** One kind of thing that happens in a tick; the seeded generator picks which, by weight. */
export type Actor = {
  readonly name: string
  readonly weight: number
  readonly act: (world: World) => Promise<void>
}

const must = <A>(result: Result<unknown, A>): A => {
  if (!result.ok) throw new Error(`invalid simulation constant: ${JSON.stringify(result.error)}`)
  return result.value
}

const shortId = (id: string): string => id.slice(0, 8)

const messageOf = (thrown: unknown): string => (thrown instanceof Error ? thrown.message : String(thrown))

const describe = (run: RunResult<Result<{ readonly tag: string }, unknown>>): string =>
  !run.ok ? `crashed: ${run.error.message}` : run.output.ok ? "ok" : `error ${run.output.error.tag}`

/** A refusal the client may not take for an answer: the request might not have been carried out, so it asks again. */
const isTransient = (run: RunResult<Result<{ readonly tag: string }, unknown>>): boolean =>
  !run.ok || (!run.output.ok && (run.output.error.tag === "Unavailable" || run.output.error.tag === "TooMuchContention"))

const request = <I, O extends Result<{ readonly tag: string }, unknown>>(world: World, workflow: Workflow<I, O>, input: I, workflowId: string) =>
  runEphemeral(workflow, input, { handlers: world.web, policies: world.policies, workflowId })

/** The client sends (or resends) the placement under its own id, so the same order comes back however often it is retried. */
export const sendPlacement = async (world: World, placement: Placement): Promise<void> => {
  const run = await request(world, placeOrder, { lines: placement.lines }, placement.clientId)
  if (run.ok && run.output.ok) placement.orderId = run.output.value.id
  world.trace.add(`  place ${placement.clientId} -> ${describe(run)}${placement.orderId === undefined ? "" : ` order ${shortId(placement.orderId)}`}`)
}

export const sendWebhook = async (world: World, message: Message): Promise<void> => {
  const { orderId, authorizationId = "" } = message
  const run = await request(world, paymentAuthorized, { orderId, authorizationId }, `webhook:${orderId}`)
  message.delivered = !isTransient(run)
  world.trace.add(`  webhook ${shortId(orderId)} ${authorizationId} -> ${describe(run)}`)
}

export const sendCancellation = async (world: World, message: Message): Promise<void> => {
  const run = await request(world, cancelOrder, { orderId: message.orderId, reason: "customer" }, `cancel:${message.orderId}`)
  message.delivered = !isTransient(run)
  world.trace.add(`  cancel ${shortId(message.orderId)} -> ${describe(run)}`)
}

const randomLines = ({ random, skus }: World): readonly OrderLine[] => {
  const chosen = random.chance(0.4) ? [random.pick(skus)] : skus
  return chosen.map((sku) => ({
    sku,
    quantity: must(Quantity(random.int(1, 2))),
    unitPriceCents: must(Cents(random.pick([250, 500, 1000]))),
  }))
}

const place: Actor = {
  name: "place an order",
  weight: 3,
  act: async (world) => {
    const { placements, random } = world
    const retried = placements.length > 0 && random.chance(0.3) ? random.pick(placements) : undefined
    const placement = retried ?? { clientId: `client-${placements.length + 1}`, lines: randomLines(world), orderId: undefined }
    if (retried === undefined) placements.push(placement)
    await sendPlacement(world, placement)
  },
}

const placedOrders = ({ placements }: World): readonly OrderId[] => placements.flatMap(({ orderId }) => (orderId === undefined ? [] : [orderId]))

const authorize: Actor = {
  name: "payment authorized",
  weight: 6,
  act: async (world) => {
    const { random, webhooks, provider, authorizations } = world
    const orders = placedOrders(world)
    if (orders.length === 0) return
    const orderId = random.pick(orders)
    const earlier = webhooks.find((message) => message.orderId === orderId)
    if (earlier !== undefined && !random.chance(0.3)) return
    const message =
      earlier ??
      (() => {
        const declined = random.chance(0.2)
        const authorizationId = declined ? `decline-${webhooks.length + 1}` : provider.authorize(orderId)
        authorizations.set(authorizationId, orderId)
        return { orderId, authorizationId, delivered: false }
      })()
    if (earlier === undefined) webhooks.push(message)
    await sendWebhook(world, message)
  },
}

const cancel: Actor = {
  name: "customer cancels",
  weight: 1.5,
  act: async (world) => {
    const orders = placedOrders(world)
    if (orders.length === 0) return
    const orderId = world.random.pick(orders)
    const earlier = world.cancellations.find((message) => message.orderId === orderId)
    const message = earlier ?? { orderId, delivered: false }
    if (earlier === undefined) world.cancellations.push(message)
    await sendCancellation(world, message)
  },
}

/** Lets a worker run once. It may be told to die partway: then it stays down for a few ticks and its leases run out on their own. */
export const runWorker = async (world: World, slot: WorkerSlot): Promise<void> => {
  const { random, trace, tick, faults } = world
  slot.crash.revive()
  if (faults.enabled && !world.without.includes("crashes") && random.chance(0.12)) slot.crash.arm(random.int(1, 14), random.chance(0.5))
  try {
    trace.add(`  ${slot.name} advanced ${await slot.worker.runOnce()}`)
  } catch (thrown) {
    trace.add(`  ${slot.name} stopped: ${messageOf(thrown)}`)
  }
  if (slot.crash.isDown()) slot.downUntilTick = tick.current + random.int(3, 12)
  slot.crash.disarm()
}

const workersUp = ({ workers, tick }: World): readonly WorkerSlot[] => workers.filter(({ downUntilTick }) => downUntilTick <= tick.current)

const runOneWorker: Actor = {
  name: "a worker runs",
  weight: 7,
  act: async (world) => {
    const up = workersUp(world)
    if (up.length > 0) await runWorker(world, world.random.pick(up))
  },
}

/** Both workers claim at once: a lease can run out under one of them while the other takes the instance over. */
const runBothWorkers: Actor = {
  name: "both workers run together",
  weight: 1,
  act: async (world) => {
    await Promise.all(workersUp(world).map((slot) => runWorker(world, slot)))
  },
}

const advanceClock: Actor = {
  name: "time passes",
  weight: 3,
  act: ({ random, clock, trace, leaseMillis }) => {
    const millis = random.weighted([
      [random.int(1, 3_000), 6],
      [random.int(leaseMillis, leaseMillis * 3), 3],
      [random.int(5 * 60_000, 20 * 60_000), 1.5],
      [random.int(31 * 60_000, 60 * 60_000), 0.2],
    ])
    clock.advance(millis)
    trace.add(`  +${millis} ms`)
    return Promise.resolve()
  },
}

const runRelay: Actor = {
  name: "the relay runs",
  weight: 2,
  act: async ({ relay, trace }) => {
    try {
      trace.add(`  relay published ${await relay.runOnce()}`)
    } catch (thrown) {
      trace.add(`  relay stopped: ${messageOf(thrown)}`)
    }
  },
}

const runConsumer: Actor = {
  name: "the consumer runs",
  weight: 2,
  act: async ({ consumer, trace, random }) => {
    const deliveries = random.int(1, 4)
    for (let delivered = 0; delivered < deliveries; delivered += 1) {
      try {
        if (!(await consumer.step())) return
        trace.add(`  consumer applied up to ${consumer.position()}`)
      } catch (thrown) {
        trace.add(`  consumer stopped: ${messageOf(thrown)}`)
        return
      }
    }
  },
}

export const actors: readonly Actor[] = [place, authorize, cancel, runOneWorker, runBothWorkers, advanceClock, runRelay, runConsumer]
