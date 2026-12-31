import { afterAll, beforeAll, beforeEach } from "vitest"
import {
  createDatabase,
  defaultDatabaseUrl,
  query,
  type Database,
} from "@pure-fp-backend/framework/db"
import { processedRequests } from "@pure-fp-backend/framework/dedup"
import { migrationsDirectory } from "../../adapters/pg/migrations.ts"
import { orders, stockHolds, stockItems } from "../../adapters/pg/schema/index.ts"
import { outbox } from "@pure-fp-backend/framework/outbox"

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
