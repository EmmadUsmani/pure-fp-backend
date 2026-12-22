import { asc } from "drizzle-orm"
import { afterAll, beforeAll, beforeEach } from "vitest"
import { history, instances, schedules, signals } from "@pure-fp-backend/framework/adapters/pg"
import { createDatabase, defaultDatabaseUrl, query, type Database } from "@pure-fp-backend/framework/db"

/** A migrated database whose `workflow` tables are emptied before every test; closed after the file's tests. */
export const useWorkflowDatabase = (url = process.env.DATABASE_URL ?? defaultDatabaseUrl): Database => {
  const database = createDatabase({ url })

  beforeAll(() => database.migrate())
  beforeEach(() =>
    database.transaction(async (tx) => {
      for (const table of [signals, history, instances, schedules]) await tx.execute(query.delete(table))
    }),
  )
  afterAll(() => database.close())

  return database
}

/** Every row of every workflow table, as one JSON text. */
export const storedWorkflowData = (database: Database): Promise<string> =>
  database.transaction(async (tx) =>
    JSON.stringify(
      {
      instances: await tx.rows(query.select().from(instances).orderBy(asc(instances.id))),
      history: await tx.rows(query.select().from(history).orderBy(asc(history.instanceId), asc(history.runNumber), asc(history.seq))),
      signals: await tx.rows(query.select().from(signals).orderBy(asc(signals.id))),
      schedules: await tx.rows(query.select().from(schedules).orderBy(asc(schedules.name))),
      },
      (_key, value: unknown) => (typeof value === "bigint" ? value.toString() : value),
    ),
  )
