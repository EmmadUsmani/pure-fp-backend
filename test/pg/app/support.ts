import { asc } from "drizzle-orm"
import { beforeEach } from "vitest"
import { paymentCharges, paymentVoids } from "../../../adapters/pg/schema/index.ts"
import { history, instances, schedules, signals } from "../../../adapters/pg/schema/index.ts"
import { defaultDatabaseUrl, query, type Database } from "../../../app/db/index.ts"
import { createDurableWorker, createWebApp, parseConfig, pgBackend, type Backend } from "../../../app/roles/index.ts"
import type { Order } from "../../../core/orders/index.ts"
import type { DurableWorker } from "../../../app/runtime/index.ts"
import type { App } from "../../../app/http/index.ts"
import { useDatabase } from "../support.ts"

export const databaseUrl = process.env.DATABASE_URL ?? defaultDatabaseUrl

export const lines = [
  { sku: "sku-a", quantity: 2, unitPriceCents: 500 },
  { sku: "sku-b", quantity: 1, unitPriceCents: 250 },
]

/** `useDatabase`, plus the payment and workflow tables, emptied before every test. */
export const useAppDatabase = (): Database => {
  const database = useDatabase()
  beforeEach(() =>
    database.transaction(async (tx) => {
      for (const table of [signals, history, instances, schedules, paymentCharges, paymentVoids]) await tx.execute(query.delete(table))
    }),
  )
  return database
}

export const chargeRows = (database: Database) =>
  database.transaction((tx) => tx.rows(query.select().from(paymentCharges).orderBy(asc(paymentCharges.chargeId))))

export const seedFor = (stock: string) => {
  const config = parseConfig([], { PFB_SEED_STOCK: stock })
  if (!config.ok) throw new Error(config.error)
  return config.value.seedStock
}

export type Inspected = {
  readonly status: string
  readonly output?: { readonly ok: boolean; readonly error?: { readonly tag: string } }
  readonly steps: readonly { readonly type: string; readonly items?: readonly string[] }[]
}

/** A client for the HTTP application, answering with parsed JSON. */
export const client = (app: Pick<App, "fetch">) => {
  const send = (method: string, path: string, body?: unknown) =>
    app.fetch(
      new Request(`http://localhost${path}`, {
        method,
        ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
      }),
    )
  return {
    send,
    place: async (): Promise<Order> => (await (await send("POST", "/orders", { lines })).json()) as Order,
    order: async (id: string) => (await (await send("GET", `/orders/${id}`)).json()) as Order & { readonly chargeId?: string },
    checkout: async (id: string) => (await (await send("GET", `/workflows/checkout:${id}`)).json()) as Inspected,
    authorize: (orderId: string, authorizationId = "auth-1") => send("POST", "/payments/webhook", { orderId, authorizationId }),
  }
}

/** A Postgres backend, its web application and a worker, closed after the test. */
export const startPgApp = async (
  cleanup: (close: () => Promise<void>) => void,
  options: { readonly stock?: string; readonly workerOptions?: Parameters<typeof createDurableWorker>[1] } = {},
): Promise<{ readonly backend: Backend; readonly worker: DurableWorker } & ReturnType<typeof client>> => {
  const backend = pgBackend({ databaseUrl })
  cleanup(() => backend.close())
  const app = await createWebApp(backend, { seed: seedFor(options.stock ?? "sku-a=5,sku-b=5") })
  return { backend, worker: createDurableWorker(backend, options.workerOptions), ...client(app) }
}
