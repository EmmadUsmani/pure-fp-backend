import { checkoutHandlers, cartCheckedOut } from "../../modules/checkout/index.ts"
import { markShipped } from "../../modules/orders/index.pure.ts"
import { placeOrder } from "../../modules/checkout/index.pure.ts"
import { kafkaConsumer, type KafkaConsumer, type KafkaConsumerOptions } from "@pure-fp-backend/framework/consumers/kafka"
import { rabbitConsumer, startWhenPossible, type RabbitConsumer, type RabbitConsumerOptions } from "@pure-fp-backend/framework/consumers/rabbit"
import { routes } from "../http/routes.ts"
import { dashboardRoutes, type DashboardOptions } from "@pure-fp-backend/framework/dashboard"
import { createApp, type App } from "@pure-fp-backend/framework/http"
import { createLiveHub, liveRoute } from "../../modules/live/index.ts"
import { liveOperations } from "../liveOperations.ts"
import { createRelay, type Relay } from "@pure-fp-backend/framework/outbox"
import { combineHandlers, createScheduler, createWorker, type DurableWorker, type Scheduler, type WorkerOptions } from "@pure-fp-backend/framework/runtime"
import type { Backend } from "./backend.ts"
import type { StockSeed } from "./config.ts"
import { durableWorkflows, schedules } from "./durable.ts"
import { appHandlers } from "./handlers.ts"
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
  const handlers = appHandlers(backend)
  await seedStock(handlers, seed)
  const hub = await createLiveHub({ events: backend.liveEvents, ...liveOperations({ handlers }) })
  const pages = dashboardRoutes({ store: backend.workflowStore, workflows: durableWorkflows, ...dashboard })
  const app = createApp(routes, { handlers, sockets: [liveRoute(hub)], fetchHandlers: [(request, { remoteAddress }) => pages.handle(request, remoteAddress)] })
  return { ...app, close: () => hub.close() }
}

/** Runs the durable workflows (the checkout and the maintenance job) from the workflow store. */
export const createDurableWorker = (backend: Backend, options: Partial<WorkerOptions> = {}): DurableWorker =>
  createWorker({ workflows: durableWorkflows, store: backend.workflowStore, handlers: backend.handlers, ...options })

/** Starts the instance of each cron tick as it comes due. */
export const createCronScheduler = (backend: Backend): Scheduler => createScheduler({ store: backend.workflowStore, schedules })

/** Publishes the outbox; undefined for a backend without one. */
export const createOutboxRelay = ({ outbox }: Backend): Relay | undefined =>
  outbox === undefined ? undefined : createRelay({ database: outbox.database, bus: outbox.bus, url: outbox.url })

/** What a test or a deployment may change about the cart consumer; the defaults are the application's own. */
export type CartConsumerOptions = Pick<
  Partial<KafkaConsumerOptions<unknown, unknown, never>>,
  "groupId" | "topic" | "deadLetterTopic" | "maxAttempts" | "retryBackoffMillis" | "concurrency" | "log" | "clientId"
> & { readonly brokers: readonly string[] }

/** Consumes the cart service's `cart.checked_out` events and places an order for each, once, however often one is delivered. */
export const createCartConsumer = (backend: Backend, { brokers, ...overrides }: CartConsumerOptions): KafkaConsumer =>
  kafkaConsumer({
    brokers,
    groupId: cartCheckedOut.groupId,
    topic: cartCheckedOut.topic,
    schema: cartCheckedOut.schema,
    workflow: placeOrder,
    toInput: cartCheckedOut.toInput,
    runtime: { handlers: combineHandlers(backend.handlers, checkoutHandlers(backend.workflowStore)) },
    ...overrides,
  })

/** What a test or a deployment may change about the warehouse consumer; the defaults are the application's own. */
export type WarehouseConsumerOptions = Pick<
  Partial<RabbitConsumerOptions<unknown, unknown, never>>,
  "queue" | "exchange" | "maxAttempts" | "deadLetterExchange" | "log"
> & { readonly url: string; readonly retryBackoffMillis?: number }

/**
 * Consumes the warehouse's `ShipmentDispatched` events and marks each order shipped, once, however often one is
 * delivered. Starting does not wait for the warehouse: until it has declared its exchange the consumer keeps trying.
 */
export const createWarehouseConsumer = (backend: Backend, { url, retryBackoffMillis, ...overrides }: WarehouseConsumerOptions): RabbitConsumer =>
  startWhenPossible(
    rabbitConsumer({
      url,
      exchange: warehouseShipments.exchange,
      queue: warehouseShipments.queue,
      routingKey: warehouseShipments.routingKey,
      schema: warehouseShipments.schema,
      workflow: markShipped,
      toInput: warehouseShipments.toInput,
      runtime: { handlers: backend.handlers },
      ...overrides,
    }),
    { ...(retryBackoffMillis === undefined ? {} : { retryBackoffMillis }), ...(overrides.log === undefined ? {} : { log: overrides.log }) },
  )
