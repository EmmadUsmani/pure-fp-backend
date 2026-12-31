import { asc } from "drizzle-orm"
import { beforeEach } from "vitest"
import { history, instances, schedules, signals } from "@pure-fp-backend/framework/workflow-store/db"
import { paymentCharges, paymentVoids } from "../../../adapters/pg/schema/index.ts"
import { defaultDatabaseUrl, query, type Database } from "@pure-fp-backend/framework/db"
import { createDurableWorker, createWebApp, pgBackend, type Backend } from "../../../app/roles/index.ts"
import type { DurableWorker } from "@pure-fp-backend/framework/runtime"
import { client, seedFor } from "../../app/roles/support.ts"
import { useDatabase } from "../support.ts"

export const databaseUrl = process.env.DATABASE_URL ?? defaultDatabaseUrl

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
