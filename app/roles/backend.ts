import { kafkaEventBus } from "../../adapters/kafka/index.ts"
import { loggingEventBus, memoryMaintenance, memoryOrderStore, memoryPaymentProvider, memoryStockStore, memoryWorkflowStore } from "../../adapters/memory/index.ts"
import type { MemoryCharge, MemoryOrderStore, MemoryStockStore } from "../../adapters/memory/index.ts"
import { pgMaintenance, pgOrderStore, pgPaymentProvider, pgStockStore, pgWorkflowStore } from "../../adapters/pg/index.ts"
import { createDatabase, type Database } from "../db/index.ts"
import type { EventBus } from "../relay/index.ts"
import { combineHandlers, type Handlers, type WorkflowStore } from "../runtime/index.ts"
import type { AppConfig } from "./config.ts"

/** Where the application's outbox lives, for the relay: only a database-backed application has one. */
export type OutboxSource = { readonly database: Database; readonly url: string; readonly bus: EventBus }

/** Everything the roles share: the adapters that carry out the domain's requests, and the workflow store. */
export type Backend = {
  /** Orders, stock, payments and maintenance. */
  readonly handlers: Handlers
  readonly workflowStore: WorkflowStore
  readonly outbox?: OutboxSource
  close(): Promise<void>
}

/** The in-memory backend, with its stores exposed so a test can look inside. */
export type MemoryBackend = Backend & {
  readonly orders: MemoryOrderStore
  readonly stock: MemoryStockStore
  charges(): readonly MemoryCharge[]
}

/** One process, no Docker: every store lives in this process and is gone when it exits. */
export const memoryBackend = (): MemoryBackend => {
  const orders = memoryOrderStore()
  const stock = memoryStockStore()
  const payments = memoryPaymentProvider({ approveUnknown: true })
  return {
    handlers: combineHandlers(orders.handlers, stock.handlers, payments.handlers, memoryMaintenance()),
    workflowStore: memoryWorkflowStore(),
    orders,
    stock,
    charges: () => payments.charges(),
    close: async () => undefined,
  }
}

/**
 * Postgres for the application's data and, in the `workflow` schema of the same database or of `workflowDatabaseUrl`, the workflows.
 * The relay publishes the outbox to Kafka when `kafkaBrokers` is given and only logs it otherwise.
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
    workflowStore: pgWorkflowStore(workflowDatabase),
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
