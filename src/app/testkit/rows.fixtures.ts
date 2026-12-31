import { asc, eq } from "drizzle-orm"
import { orders } from "../../modules/orders/index.ts"
import { stockHolds, stockItems } from "../../modules/inventory/index.ts"
import { outbox } from "@pure-fp-backend/framework/outbox"
import { query, type Database } from "@pure-fp-backend/framework/db"

export const outboxRows = (database: Database) =>
  database.transaction((tx) => tx.rows(query.select().from(outbox).orderBy(asc(outbox.createdAt))))

export const orderRows = (database: Database) => database.transaction((tx) => tx.rows(query.select().from(orders)))

export const stockItemRows = (database: Database) => database.transaction((tx) => tx.rows(query.select().from(stockItems)))

export const holdRows = (database: Database) =>
  database.transaction((tx) => tx.rows(query.select().from(stockHolds).orderBy(asc(stockHolds.holdId))))

/** The events of one aggregate type in the outbox, oldest first, without the `aggregateVersion` the writer stamps on an order's. */
export const outboxEvents = <E>(db: Database, aggregatetype: "order" | "stock") => async (): Promise<readonly E[]> => {
  const rows = await db.transaction((tx) =>
    tx.rows(query.select({ payload: outbox.payload }).from(outbox).where(eq(outbox.aggregatetype, aggregatetype)).orderBy(asc(outbox.createdAt))),
  )
  return rows.map(({ payload }) => Object.fromEntries(Object.entries(payload as object).filter(([key]) => key !== "aggregateVersion")) as E)
}
