import { Now, ok } from "@pure-fp-backend/framework"
import {
  faulty,
  crashable,
  crashSwitch,
  createConsumer,
  createTrace,
  fakeClock,
  seededRandom,
  type Consumer,
  type ConsumerFate,
  type CrashSwitch,
  type FakeClock,
  type FaultKind,
  type FaultOptions,
  type RateTable,
  type SeededRandom,
  type Trace,
} from "@pure-fp-backend/framework/testing"
import { faultyEventBus } from "@pure-fp-backend/framework/event-bus/faulty"
import { faultyWorkflowStore, interceptStore } from "@pure-fp-backend/framework/workflow-store/faulty"
import { memoryEventBus, type MemoryEventBus } from "@pure-fp-backend/framework/event-bus/memory"
import { memoryWorkflowStore } from "@pure-fp-backend/framework/workflow-store/memory"
import { memoryMaintenance } from "../../../modules/maintenance/index.ts"
import { memoryOrderStore, type MemoryOrderStore } from "../../../modules/orders/index.ts"
import {
  memoryPaymentProvider,
  type MemoryPaymentProvider,
} from "../../../modules/payments/index.ts"
import { memoryStockStore, type MemoryStockStore } from "../../../modules/inventory/index.ts"
import { checkoutHandlers } from "../../../modules/checkout/index.ts"
import { Quantity, Sku, type OrderId } from "../../../shared/brand.pure.ts"
import { emptyStock } from "../../../modules/inventory/index.pure.ts"
import type { OrderLine } from "../../../modules/orders/index.pure.ts"
import { durableWorkflows } from "../../roles/durable.ts"
import {
  builtinHandlers,
  combineHandlers,
  createWorker,
  handler,
  type DurableWorker,
  type Handlers,
  type RetryPolicies,
  type WorkflowStore,
} from "@pure-fp-backend/framework/runtime"
import { createMemoryRelay, type MemoryRelay } from "./relay.ts"

/** Switches that turn one kind of trouble off, for narrowing a failure or for a negative control. */
export type Without =
  /** No call that did its work answers with a rejection (adapters, workflow store and bus). */
  | "rejectAfter"
  /** The workflow store the workers use never fails. */
  | "storeFaults"
  /** Workers never die mid-flight. */
  | "crashes"
  /** The consumer applies a redelivered event again. */
  | "consumerDedup"

export type WorldOptions = {
  readonly seed: number
  readonly without?: readonly Without[]
}

export type WorkerSlot = {
  readonly name: string
  readonly worker: DurableWorker
  readonly crash: CrashSwitch
  /** The tick from which the slot is scheduled again after a crash. */
  downUntilTick: number
}

/** A client's attempt to place an order, repeated with the same id (the Idempotency-Key) until it gets an answer. */
export type Placement = {
  readonly clientId: string
  readonly lines: readonly OrderLine[]
  orderId: OrderId | undefined
}

/** A message the payment provider or the customer sends about an order, resent until it is accepted. */
export type Message = { readonly orderId: OrderId; readonly authorizationId?: string; delivered: boolean }

export type World = {
  readonly seed: number
  readonly without: readonly Without[]
  readonly random: SeededRandom
  readonly clock: FakeClock
  readonly trace: Trace
  readonly leaseMillis: number
  readonly skus: readonly Sku[]
  readonly initialStock: ReadonlyMap<Sku, number>
  readonly orders: MemoryOrderStore
  readonly stock: MemoryStockStore
  readonly provider: MemoryPaymentProvider
  readonly store: WorkflowStore
  readonly bus: MemoryEventBus
  readonly relay: MemoryRelay
  readonly consumer: Consumer
  /** What an ephemeral workflow (an HTTP request) runs against: the adapters, faulted, and the checkout's start and signal. */
  readonly web: Handlers
  readonly policies: RetryPolicies
  readonly workers: readonly WorkerSlot[]
  readonly placements: Placement[]
  readonly webhooks: Message[]
  readonly cancellations: Message[]
  /** Which order each authorization the provider issued belongs to. */
  readonly authorizations: Map<string, OrderId>
  readonly faults: { enabled: boolean }
  readonly tick: { current: number }
}

const rates: RateTable = {
  default: { rejectBefore: 0.04, rejectAfter: 0.04 },
  byName: {
    "orders/Save": { rejectBefore: 0.04, rejectAfter: 0.05, conflict: 0.08 },
    "inventory/Save": { rejectBefore: 0.04, rejectAfter: 0.05, conflict: 0.08 },
    "payments/Capture": { rejectBefore: 0.1, rejectAfter: 0.25 },
    "payments/VoidAuthorization": { rejectBefore: 0.08, rejectAfter: 0.08 },
    "checkout/Start": { rejectBefore: 0.1, rejectAfter: 0.1 },
    "checkout/Signal": { rejectBefore: 0.1, rejectAfter: 0.1 },
    append: { rejectBefore: 0.02, rejectAfter: 0.03, stall: 0.01 },
    appendSignal: { rejectBefore: 0.02, rejectAfter: 0.03 },
    setStatus: { rejectBefore: 0.02, rejectAfter: 0.02 },
    release: { rejectBefore: 0.05, rejectAfter: 0.02 },
    claim: { rejectBefore: 0.03, rejectAfter: 0.03 },
    publish: { rejectBefore: 0.1, rejectAfter: 0.1 },
  },
}

const withoutRejectAfter = ({ default: base, byName = {} }: RateTable): RateTable => ({
  default: { ...base, rejectAfter: 0 },
  byName: Object.fromEntries(Object.entries(byName).map(([name, rate]) => [name, { ...rate, rejectAfter: 0 }])),
})

const unwrap = <A>(result: { readonly ok: true; readonly value: A } | { readonly ok: false; readonly error: unknown }): A => {
  if (!result.ok) throw new Error(`invalid simulation constant: ${JSON.stringify(result.error)}`)
  return result.value
}

const startingStock: readonly (readonly [string, number])[] = [
  ["sku-a", 12],
  ["sku-b", 9],
]

const shortId = (id: string): string => id.slice(0, 8)

export const createWorld = ({ seed, without = [] }: WorldOptions): World => {
  const random = seededRandom(seed)
  const clock = fakeClock()
  const trace = createTrace()
  const faults = { enabled: true }
  const tick = { current: 0 }
  const leaseMillis = 15_000
  const skus = startingStock.map(([name]) => unwrap(Sku(name)))
  const initialStock = new Map(startingStock.map(([name, quantity]) => [unwrap(Sku(name)), quantity]))

  const orders = memoryOrderStore()
  const stock = memoryStockStore(
    startingStock.map(([name, quantity]) => ({ ...emptyStock(unwrap(Sku(name))), onHand: unwrap(Quantity(quantity)) })),
  )
  const provider = memoryPaymentProvider()
  const store = memoryWorkflowStore()
  const adapters = combineHandlers(orders.handlers, stock.handlers, provider.handlers, memoryMaintenance())

  const faultOptions = (name: string): FaultOptions => ({
    random: random.next,
    rates: without.includes("rejectAfter") ? withoutRejectAfter(rates) : rates,
    enabled: () => faults.enabled,
    stall: () => clock.advance(random.int(leaseMillis, leaseMillis * 2)),
    onFault: (what, kind: Exclude<FaultKind, "pass">) => trace.add(`  fault ${kind} ${what} (${name})`),
  })

  const bus = memoryEventBus()
  const relay = createMemoryRelay({
    orders,
    stock,
    bus: faultyEventBus(bus.bus, faultOptions("relay")),
    crashBeforeMark: () => faults.enabled && random.chance(0.15),
  })
  const consumer = createConsumer({
    bus,
    dedup: !without.includes("consumerDedup"),
    fate: (): ConsumerFate => {
      if (!faults.enabled) return "applyAndAck"
      return random.weighted<ConsumerFate>([
        ["applyAndAck", 8],
        ["dieBeforeApplying", 1],
        ["dieBeforeAck", 2],
      ])
    },
  })

  const policy = { maxAttempts: 2, baseDelayMillis: 0, timeoutMillis: 2_000_000_000 }
  const web = faulty(
    combineHandlers(adapters, checkoutHandlers(store), handler(Now, async () => ok({ epochMillis: clock.now() }))),
    faultOptions("web"),
  )
  const policies: RetryPolicies = Object.fromEntries(
    [...Object.keys(web), ...Object.keys(builtinHandlers)].map((type) => [type, policy]),
  )

  const workers = ["worker-1", "worker-2"].map((name): WorkerSlot => {
    const crash = crashSwitch((during, effectStands) =>
      trace.add(`  crash ${name} during ${during} (${effectStands ? "its effect stands" : "its effect did not happen"})`),
    )
    const worker = createWorker({
      workflows: durableWorkflows,
      store: interceptStore(without.includes("storeFaults") ? store : faultyWorkflowStore(store, faultOptions(name)), crash.guard),
      handlers: crashable(faulty(adapters, faultOptions(name)), crash),
      policies,
      owner: name,
      leaseMillis,
      batch: 3,
      clock: clock.now,
      replayEveryStep: random.chance(0.5),
      log: (message) => trace.add(`  ${name} log: ${message.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, shortId)}`),
    })
    return { name, worker, crash, downUntilTick: 0 }
  })

  return {
    seed,
    without,
    random,
    clock,
    trace,
    leaseMillis,
    skus,
    initialStock,
    orders,
    stock,
    provider,
    store,
    bus,
    relay,
    consumer,
    web,
    policies,
    workers,
    placements: [],
    webhooks: [],
    cancellations: [],
    authorizations: new Map(),
    faults,
    tick,
  }
}
