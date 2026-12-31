import { kafkaEventBus } from "@pure-fp-backend/framework/event-bus/kafka"
import { kafkaOrderEvents, memoryLiveEvents, type OrderEventSource } from "../../modules/live/index.ts"
import { loggingEventBus } from "../loggingEventBus.ts"
import { memoryMaintenance, pgMaintenance } from "../../modules/maintenance/index.ts"
import { memoryOrderStore, type MemoryOrderStore, pgOrderStore } from "../../modules/orders/index.ts"
import { memoryPaymentProvider, type MemoryCharge, pgPaymentProvider } from "../../modules/payments/index.ts"
import { memoryStockStore, type MemoryStockStore, pgStockStore } from "../../modules/inventory/index.ts"
import { memoryWorkflowStore } from "@pure-fp-backend/framework/workflow-store/memory"
import { dbWorkflowStore } from "@pure-fp-backend/framework/workflow-store/db"
import { createDatabase, type Database } from "@pure-fp-backend/framework/db"
import type { EventBus } from "@pure-fp-backend/framework/outbox"
import { combineHandlers, type Handlers, type WorkflowStore } from "@pure-fp-backend/framework/runtime"
import type { AppConfig } from "./config.ts"

/** Where the application's outbox lives, for the relay: only a database-backed application has one. */
export type OutboxSource = { readonly database: Database; readonly url: string; readonly bus: EventBus }

/** Everything the roles share: the adapters that carry out the domain's requests, and the workflow store. */
export type Backend = {
  /** Orders, stock, payments and maintenance. */
  readonly handlers: Handlers
  readonly workflowStore: WorkflowStore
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
  return {
    handlers: live.observe(combineHandlers(orders.handlers, stock.handlers, payments.handlers, memoryMaintenance())),
    workflowStore: memoryWorkflowStore(),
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
export const pgBackend = ({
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
    handlers: combineHandlers(pgOrderStore(database), pgStockStore(database), pgPaymentProvider(database), pgMaintenance(database)),
    workflowStore: dbWorkflowStore(workflowDatabase),
    liveEvents: kafkaBrokers === undefined ? noLiveEvents : kafkaOrderEvents({ brokers: kafkaBrokers }),
    outbox: { database, url: databaseUrl, bus: kafka ?? loggingEventBus() },
    close: async () => {
      await kafka?.close()
      await database.close()
      if (workflowDatabase !== database) await workflowDatabase.close()
    },
  }
}

export const createBackend = ({ databaseUrl, workflowDatabaseUrl, kafkaBrokers }: Pick<AppConfig, "databaseUrl" | "workflowDatabaseUrl" | "kafkaBrokers">): Backend =>
  databaseUrl === undefined ? memoryBackend() : pgBackend({ databaseUrl, workflowDatabaseUrl, kafkaBrokers })
