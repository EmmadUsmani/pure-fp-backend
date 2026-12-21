import { afterAll, beforeAll, beforeEach } from "vitest"
import { createDatabase, defaultDatabaseUrl, query, type Database } from "../../app/db/index.ts"
import { orders, outbox, stockHolds, stockItems } from "../../adapters/pg/schema/index.ts"
import { processedRequests } from "../../app/db/processedRequests.ts"

/** A migrated database whose tables are emptied before every test; closed after the file's tests. */
export const useDatabase = (): Database => {
  const database = createDatabase({ url: process.env.DATABASE_URL ?? defaultDatabaseUrl })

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
