import { kafkaEventBus } from "@pure-fp-backend/framework/event-bus/kafka"
import { createDatabase, type Database } from "@pure-fp-backend/framework/db"
import { createBackend, dbDriver, memoryDriver, type Backend as ModuleBackend, type Module } from "@pure-fp-backend/framework/module"
import type { EventBus } from "@pure-fp-backend/framework/outbox"
import type { Handlers } from "@pure-fp-backend/framework/runtime"
import { memoryStockStore, type MemoryStockStore, inventoryModule } from "../../modules/inventory/index.ts"
import { kafkaOrderEvents, memoryLiveEvents, type OrderEventSource } from "../../modules/live/index.ts"
import { memoryOrderStore, type MemoryOrderStore, ordersModule } from "../../modules/orders/index.ts"
import { memoryPaymentProvider, type MemoryCharge, paymentsModule } from "../../modules/payments/index.ts"
import { loggingEventBus } from "../loggingEventBus.ts"
import { modules } from "../modules.ts"
import type { AppConfig } from "./config.ts"

/** Where the application's outbox lives, for the relay: only a database-backed application has one. */
export type OutboxSource = { readonly database: Database; readonly url: string; readonly bus: EventBus }

/** Everything the roles share: the modules wired to a driver, plus what only the application knows about. */
export type Backend = ModuleBackend & {
  /** Where the live socket learns that an order changed. */
  readonly liveEvents: OrderEventSource
  readonly outbox?: OutboxSource
  close(): Promise<void>
}

/** The in-memory backend, with its stores exposed so a test can look inside. */
export type MemoryBackend = Backend & {
  readonly orders: MemoryOrderStore
  readonly stock: MemoryStockStore
  charges(): readonly MemoryCharge[]
}

/** An order source that never reports anything: a socket on it serves snapshots and no changes. */
export const noLiveEvents: OrderEventSource = { listen: async () => ({ close: async () => undefined }) }

/**
 * One process, no Docker: every store lives in this process and is gone when it exits. Every order save that
 * any role makes through `handlers` is reported to the live socket, with the version the store gave it.
 */
export const memoryBackend = (): MemoryBackend => {
  const orders = memoryOrderStore()
  const stock = memoryStockStore()
  const payments = memoryPaymentProvider({ approveUnknown: true })
  const live = memoryLiveEvents()
  // These modules get the stores made here in place of ones of their own, so that they can be looked into.
  const exposed = new Map<string, Handlers>([
    [ordersModule.name, orders.handlers],
    [inventoryModule.name, stock.handlers],
    [paymentsModule.name, payments.handlers],
  ])
  const withExposedStore = (module: Module): Module => {
    const handlers = exposed.get(module.name)
    return handlers === undefined ? module : { ...module, handlers: { ...module.handlers, memory: () => handlers } }
  }
  const backend = createBackend({ modules: modules.map(withExposedStore), driver: memoryDriver() })
  return {
    ...backend,
    handlers: live.observe(backend.handlers),
    liveEvents: live.source,
    orders,
    stock,
    charges: () => payments.charges(),
    close: async () => undefined,
  }
}

/**
 * Postgres for the application's data and, in the `workflow` schema of the same database or of `workflowDatabaseUrl`, the workflows.
 * The relay publishes the outbox to Kafka when `kafkaBrokers` is given and only logs it otherwise, and the live
 * socket reads order changes back from Kafka's `order.events`; without Kafka the socket has no changes to report.
 */
export const dbBackend = ({
  databaseUrl,
  workflowDatabaseUrl,
  kafkaBrokers,
}: {
  readonly databaseUrl: string
  readonly workflowDatabaseUrl?: string | undefined
  readonly kafkaBrokers?: readonly string[] | undefined
}): Backend => {
  const database = createDatabase({ url: databaseUrl })
  const kafka = kafkaBrokers === undefined ? undefined : kafkaEventBus({ brokers: kafkaBrokers })
  const workflowDatabase = workflowDatabaseUrl === undefined ? database : createDatabase({ url: workflowDatabaseUrl })
  return {
    ...createBackend({ modules, driver: dbDriver({ database, workflowDatabase }) }),
    liveEvents: kafkaBrokers === undefined ? noLiveEvents : kafkaOrderEvents({ brokers: kafkaBrokers }),
    outbox: { database, url: databaseUrl, bus: kafka ?? loggingEventBus() },
    close: async () => {
      await kafka?.close()
      await database.close()
      if (workflowDatabase !== database) await workflowDatabase.close()
    },
  }
}

/** The backend the configuration asks for: Postgres when there is a `databaseUrl`, memory otherwise. */
export const openBackend = ({ databaseUrl, workflowDatabaseUrl, kafkaBrokers }: Pick<AppConfig, "databaseUrl" | "workflowDatabaseUrl" | "kafkaBrokers">): Backend =>
  databaseUrl === undefined ? memoryBackend() : dbBackend({ databaseUrl, workflowDatabaseUrl, kafkaBrokers })
