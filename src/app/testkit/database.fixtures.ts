import { afterAll, beforeAll, beforeEach } from "vitest"
import {
  createDatabase,
  defaultDatabaseUrl,
  query,
  type Database,
} from "@pure-fp-backend/framework/db"
import { processedRequests } from "@pure-fp-backend/framework/dedup"
import { migrationsDirectory } from "../db/migrations.ts"
import { orders } from "../../modules/orders/index.ts"
import { stockHolds, stockItems } from "../../modules/inventory/index.ts"
import { outbox } from "@pure-fp-backend/framework/outbox"

export { migrationsDirectory }

/** A migrated database whose tables are emptied before every test; closed after the file's tests. */
export const useDatabase = (): Database => {
  const database = createDatabase({ url: process.env.DATABASE_URL ?? defaultDatabaseUrl, migrations: migrationsDirectory })

  beforeAll(() => database.migrate())
  beforeEach(() =>
    database.transaction(async (tx) => {
      for (const table of [outbox, stockHolds, stockItems, orders, processedRequests]) {
        await tx.execute(query.delete(table))
      }
    }),
  )
  afterAll(() => database.close())

  return database
}
