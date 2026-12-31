import { cartCheckedOut } from "../../modules/checkout/index.ts"
import { kafkaConsumer, type KafkaConsumer, type KafkaConsumerOptions } from "@pure-fp-backend/framework/consumers/kafka"
import { rabbitConsumer, startWhenPossible, type RabbitConsumer, type RabbitConsumerOptions } from "@pure-fp-backend/framework/consumers/rabbit"
import { appRoutes } from "../http/routes.ts"
import { dashboardRoutes, type DashboardOptions } from "@pure-fp-backend/framework/dashboard"
import { createApp, type App } from "@pure-fp-backend/framework/http"
import { createLiveHub, liveRoute } from "../../modules/live/index.ts"
import { liveOperations } from "../liveOperations.ts"
import type { KafkaConsumerDefinition, RabbitConsumerDefinition } from "@pure-fp-backend/framework/module"
import { createRelay, type Relay } from "@pure-fp-backend/framework/outbox"
import { createScheduler, createWorker, type DurableWorker, type Scheduler, type WorkerOptions } from "@pure-fp-backend/framework/runtime"
import type { Backend } from "./backend.ts"
import type { StockSeed } from "./config.ts"
import { seedStock } from "./seedStock.ts"
import { warehouseShipments } from "../../modules/orders/index.ts"

/** The HTTP application with its live socket; `close` stops the socket's hub. */
export type WebApp = App & { close(): Promise<void> }

/** What a deployment may change about the web application: the stock to seed, and who sees what on the dashboard. */
export type WebAppOptions = {
  readonly seed?: readonly StockSeed[]
  readonly dashboard?: Pick<DashboardOptions, "authorize" | "revealPayloads">
}

/**
 * The HTTP application: routes run as ephemeral workflows, and reach the durable ones through the workflow store.
 * `GET /orders/live` upgrades to the WebSocket of the live hub, which reads order changes from the backend's
 * `liveEvents` and loads snapshots and runs cancels on the same handlers as the routes. `GET /dashboard` is the
 * read-only workflow dashboard over the same workflow store.
 */
export const createWebApp = async (backend: Backend, { seed = [], dashboard = {} }: WebAppOptions = {}): Promise<WebApp> => {
  const { handlers } = backend
  await seedStock(handlers, seed)
  const hub = await createLiveHub({ events: backend.liveEvents, ...liveOperations({ handlers }) })
  const pages = dashboardRoutes({ store: backend.workflowStore, workflows: backend.durableWorkflows, ...dashboard })
  const app = createApp(appRoutes(backend.routes), { handlers, sockets: [liveRoute(hub)], fetchHandlers: [(request, { remoteAddress }) => pages.handle(request, remoteAddress)] })
  return { ...app, close: () => hub.close() }
}

/** Runs the durable workflows (the checkout and the maintenance job) from the workflow store. */
export const createDurableWorker = (backend: Backend, options: Partial<WorkerOptions> = {}): DurableWorker =>
  createWorker({ workflows: backend.durableWorkflows, store: backend.workflowStore, handlers: backend.handlers, ...options })

/** Starts the instance of each cron tick as it comes due. */
export const createCronScheduler = (backend: Backend): Scheduler => createScheduler({ store: backend.workflowStore, schedules: backend.schedules })

/** Publishes the outbox; undefined for a backend without one. */
export const createOutboxRelay = ({ outbox }: Backend): Relay | undefined =>
  outbox === undefined ? undefined : createRelay({ database: outbox.database, bus: outbox.bus, url: outbox.url })

/** What a test or a deployment may change about a Kafka consumer; the defaults are its definition's. */
export type CartConsumerOptions = Pick<
  Partial<KafkaConsumerOptions<unknown, unknown, never>>,
  "groupId" | "topic" | "deadLetterTopic" | "maxAttempts" | "retryBackoffMillis" | "concurrency" | "log" | "clientId"
> & { readonly brokers: readonly string[] }

/** Runs a module's Kafka consumer definition on the backend's handlers. */
export const createKafkaConsumer = (
  backend: Backend,
  { topic, groupId, schema, workflow, toInput, deadLetterTopic }: KafkaConsumerDefinition,
  { brokers, ...overrides }: CartConsumerOptions,
): KafkaConsumer =>
  kafkaConsumer({
    brokers,
    groupId,
    topic,
    schema,
    workflow,
    toInput,
    ...(deadLetterTopic === undefined ? {} : { deadLetterTopic }),
    runtime: { handlers: backend.handlers },
    ...overrides,
  })

/** Consumes the cart service's `cart.checked_out` events and places an order for each, once, however often one is delivered. */
export const createCartConsumer = (backend: Backend, options: CartConsumerOptions): KafkaConsumer =>
  createKafkaConsumer(backend, cartCheckedOut, options)

/** What a test or a deployment may change about a RabbitMQ consumer; the defaults are its definition's. */
export type WarehouseConsumerOptions = Pick<
  Partial<RabbitConsumerOptions<unknown, unknown, never>>,
  "queue" | "exchange" | "maxAttempts" | "deadLetterExchange" | "log"
> & { readonly url: string; readonly retryBackoffMillis?: number }

/**
 * Runs a module's RabbitMQ consumer definition on the backend's handlers. Starting does not wait for the producer:
 * until it has declared its exchange the consumer keeps trying.
 */
export const createRabbitConsumer = (
  backend: Backend,
  { exchange, queue, routingKey, schema, workflow, toInput, deadLetterExchange }: RabbitConsumerDefinition,
  { url, retryBackoffMillis, ...overrides }: WarehouseConsumerOptions,
): RabbitConsumer =>
  startWhenPossible(
    rabbitConsumer({
      url,
      exchange,
      queue,
      routingKey,
      schema,
      workflow,
      toInput,
      ...(deadLetterExchange === undefined ? {} : { deadLetterExchange }),
      runtime: { handlers: backend.handlers },
      ...overrides,
    }),
    { ...(retryBackoffMillis === undefined ? {} : { retryBackoffMillis }), ...(overrides.log === undefined ? {} : { log: overrides.log }) },
  )

/** Consumes the warehouse's `ShipmentDispatched` events and marks each order shipped, once, however often one is delivered. */
export const createWarehouseConsumer = (backend: Backend, options: WarehouseConsumerOptions): RabbitConsumer =>
  createRabbitConsumer(backend, warehouseShipments, options)
