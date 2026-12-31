import { randomUUID } from "node:crypto"
import { call, defineRequest, defineWorkflow, ok, type Result, type Workflow } from "@pure-fp-backend/framework"
import { Connection } from "rabbitmq-client"
import { afterAll, afterEach, beforeAll } from "vitest"
import { migrationsDirectory } from "../../app/testkit/database.fixtures.ts"
import { pgOrderStore } from "./db.ts"
import { orders } from "./db.schema.ts"
import { outbox } from "@pure-fp-backend/framework/outbox"
import { markShippedInput, shipmentDispatchedKey, shipmentDispatchedSchema } from "./warehouse.ts"
import { rabbitConsumer, type RabbitConsumer } from "@pure-fp-backend/framework/consumers/rabbit"
import { createDatabase, defaultDatabaseUrl, query } from "@pure-fp-backend/framework/db"
import { dbHandler, processedRequests } from "@pure-fp-backend/framework/dedup"
import { combineHandlers, runEphemeral, type Handler, type Handlers } from "@pure-fp-backend/framework/runtime"
import { OrderId, type ShipmentId } from "../../shared/brand.pure.ts"
import { getOrder, handleOrderCommand } from "./workflows.pure.ts"
import { LoadOrder } from "./requests.pure.ts"
import { markShipped } from "./shipping.pure.ts"
import type { Order } from "./types.pure.ts"
import { and, eq, like } from "drizzle-orm"
import { openWarehouse, type Warehouse } from "../../../simulators/warehouse.ts"
import { chargeId, holdId, lines } from "./orders.fixtures.ts"

export const url = process.env.RABBITMQ_URL ?? "amqp://pfb:pfb@localhost:55672"

export const database = createDatabase({ url: process.env.DATABASE_URL ?? defaultDatabaseUrl, migrations: migrationsDirectory })
export const realHandlers = pgOrderStore(database)

/** Names every broker resource and order of a run with a prefix unique to it, so runs never meet and cleanup is exact. */
const runId = `pfb-test-${randomUUID().slice(0, 8)}`

/** Migrates the database before the file's tests, and afterwards removes the rows and broker connection it used. */
export const useBrokers = (): void => {
  beforeAll(() => database.migrate())
  afterAll(async () => {
    await database.transaction(async (tx) => {
      await tx.execute(query.delete(outbox).where(like(outbox.aggregateid, `${runId}%`)))
      await tx.execute(query.delete(orders).where(like(orders.id, `${runId}%`)))
      await tx.execute(query.delete(processedRequests).where(like(processedRequests.idempotencyKey, `%${runId}%`)))
    })
    await database.close()
    await admin.close()
  })
}

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.().catch(() => undefined)
})
export const onCleanup = (cleanup: () => Promise<unknown>): void => void cleanups.push(cleanup)

/** A second connection for looking at the broker: queue depths, dead letters and what exists. */
export const admin = new Connection(url)
admin.on("error", () => undefined)

export type Topology = {
  readonly exchange: string
  readonly queue: string
  readonly deadLetterExchange: string
  readonly deadQueue: string
}

export const topology = (label: string): Topology => {
  const queue = `${runId}.${label}.orders`
  return {
    exchange: `${runId}.${label}.warehouse`,
    queue,
    deadLetterExchange: `${queue}.dlx`,
    deadQueue: `${queue}.dead`,
  }
}

const dropTopology = async ({ exchange, queue, deadLetterExchange, deadQueue }: Topology) => {
  await admin.queueDelete({ queue }).catch(() => undefined)
  await admin.queueDelete({ queue: deadQueue }).catch(() => undefined)
  await admin.exchangeDelete({ exchange: deadLetterExchange }).catch(() => undefined)
  await admin.exchangeDelete({ exchange }).catch(() => undefined)
}

/** The messages waiting in a queue, not counting any being handled. */
export const depth = async (queue: string): Promise<number> => (await admin.queueDeclare({ queue, passive: true })).messageCount

export const exists = async (exchange: string): Promise<boolean> => {
  const channel = await admin.acquire()
  try {
    await channel.exchangeDeclare({ exchange, passive: true })
    return true
  } catch {
    return false
  } finally {
    await channel.close()
  }
}

export const eventually = async <A>(check: () => Promise<A | undefined>, what: string, attempts = 200): Promise<A> => {
  const found = await check()
  if (found !== undefined) return found
  if (attempts <= 1) throw new Error(`timed out waiting for ${what}`)
  await new Promise((resolve) => setTimeout(resolve, 25))
  return eventually(check, what, attempts - 1)
}

export type ConsumerOptions = {
  readonly handlers?: Handlers
  readonly maxAttempts?: number
  readonly exchange?: string
  readonly workflow?: Workflow<{ readonly orderId: OrderId; readonly shipmentId: ShipmentId }, Result<unknown, unknown>>
}

export type Harness = {
  readonly topology: Topology
  readonly warehouse: Warehouse
  /** What the consumer reported through its `log`. */
  readonly logged: string[]
  /** A consumer on our queue; each call is a fresh process-like instance with its own connection. */
  readonly consumer: (options?: ConsumerOptions) => RabbitConsumer
}

/** The warehouse (owning the exchange) and a way to build our consumer; everything is deleted afterwards. */
export const harness = async (label: string): Promise<Harness> => {
  const names = topology(label)
  const warehouse = await openWarehouse({ url, exchange: names.exchange })
  onCleanup(() => dropTopology(names))
  onCleanup(() => warehouse.close())
  const logged: string[] = []
  return {
    topology: names,
    warehouse,
    logged,
    consumer: ({ handlers = realHandlers, maxAttempts, exchange = names.exchange, workflow = markShipped } = {}) => {
      const consumer = rabbitConsumer({
        url,
        exchange,
        queue: names.queue,
        routingKey: shipmentDispatchedKey,
        schema: shipmentDispatchedSchema,
        workflow,
        toInput: markShippedInput,
        runtime: { handlers, policies: { [LoadOrder.type]: { maxAttempts: 1 } } },
        ...(maxAttempts === undefined ? {} : { maxAttempts }),
        log: (line) => logged.push(line),
      })
      onCleanup(() => consumer.stop())
      return consumer
    },
  }
}

const unwrap = <A>(result: unknown): A => {
  const run = result as { ok: boolean; output?: { ok: boolean; value?: A; error?: unknown } }
  if (!run.ok || run.output?.ok !== true) throw new Error(`workflow failed: ${JSON.stringify(result)}`)
  return run.output.value as A
}

const seed = defineWorkflow({ name: "test.seedPaidOrder" }, function* (input: { readonly orderId: OrderId }) {
  const placed = yield* handleOrderCommand(input.orderId, { type: "PlaceOrder", orderId: input.orderId, lines })
  if (!placed.ok) return placed
  const reserved = yield* handleOrderCommand(input.orderId, { type: "MarkReserved", holdIds: [holdId("hold-1")] })
  if (!reserved.ok) return reserved
  return yield* handleOrderCommand(input.orderId, { type: "MarkPaid", chargeId: chargeId("charge-1") })
})

export const newOrderId = (): OrderId => {
  const id = OrderId(`${runId}-${randomUUID().slice(0, 8)}`)
  if (!id.ok) throw new Error("invalid order id")
  return id.value
}

/** A new order in the database, already paid, so only the warehouse's dispatch is missing. */
export const paidOrder = async (): Promise<OrderId> => {
  const orderId = newOrderId()
  unwrap(await runEphemeral(seed, { orderId }, { handlers: realHandlers, workflowId: `seed-${orderId}` }))
  return orderId
}

/** A new order that was placed but never paid. */
export const pendingOrder = async (): Promise<OrderId> => {
  const orderId = newOrderId()
  const placing = defineWorkflow({ name: "test.seedPendingOrder" }, () => handleOrderCommand(orderId, { type: "PlaceOrder", orderId, lines }))
  unwrap(await runEphemeral(placing, undefined, { handlers: realHandlers, workflowId: `seed-${orderId}` }))
  return orderId
}

export const orderOf = async (orderId: OrderId): Promise<Order> =>
  unwrap<Order>(await runEphemeral(getOrder, { orderId }, { handlers: realHandlers }))

export const versionOf = async (orderId: OrderId): Promise<number | undefined> =>
  (await database.transaction((tx) => tx.rows(query.select({ version: orders.version }).from(orders).where(eq(orders.id, orderId)))))[0]?.version

export const shippedEvents = (orderId: OrderId): Promise<readonly unknown[]> =>
  database.transaction((tx) =>
    tx.rows(query.select().from(outbox).where(and(eq(outbox.aggregateid, orderId), eq(outbox.type, "OrderShipped")))),
  )

/** `Load` rejects for its first `failures` calls, then behaves: a database that was briefly away. */
export const flakyLoad = (failures: number): { readonly handlers: Handlers; readonly calls: () => number } => {
  const real = realHandlers[LoadOrder.type] as unknown as Handler<unknown, unknown, unknown>
  const state = { calls: 0 }
  const flaky: Handler<unknown, unknown, unknown> = async (payload, context) => {
    state.calls += 1
    if (state.calls <= failures) throw new Error("database unavailable")
    return real(payload, context)
  }
  return { handlers: { ...realHandlers, [LoadOrder.type]: flaky }, calls: () => state.calls }
}

const Tally = defineRequest<{ readonly orderId: OrderId }, never, null>()("test/Tally")

/** A workflow whose one step has an effect that is not idempotent by itself: every run appends a row. */
export const tally: Workflow<{ readonly orderId: OrderId }, Result<unknown, unknown>> = defineWorkflow(
  { name: "test.tally" },
  (input: { readonly orderId: OrderId }) => call(Tally.make({ orderId: input.orderId })),
)

/** Appends a row per execution; only the framework's request dedup (keyed on the message id) can make it once. */
export const tallyHandlers = combineHandlers(
  realHandlers,
  dbHandler(Tally, database, async ({ orderId }, tx) => {
    await tx.execute(
      query.insert(outbox).values({ id: randomUUID(), aggregatetype: "test", aggregateid: orderId, type: "Tally", payload: {}, sentAt: new Date() }),
    )
    return ok(null)
  }),
)

export const tallies = async (orderId: OrderId): Promise<number> =>
  (await database.transaction((tx) => tx.rows(query.select().from(outbox).where(and(eq(outbox.aggregateid, orderId), eq(outbox.type, "Tally")))))).length
