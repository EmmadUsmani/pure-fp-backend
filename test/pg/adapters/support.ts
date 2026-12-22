import { asc } from "drizzle-orm"
import { orders, stockHolds, stockItems } from "../../../adapters/pg/schema/index.ts"
import { outbox } from "@pure-fp-backend/framework/adapters/pg"
import { query, type Database } from "@pure-fp-backend/framework/db"

export const outboxRows = (database: Database) =>
  database.transaction((tx) => tx.rows(query.select().from(outbox).orderBy(asc(outbox.createdAt))))

export const orderRows = (database: Database) => database.transaction((tx) => tx.rows(query.select().from(orders)))

export const stockItemRows = (database: Database) => database.transaction((tx) => tx.rows(query.select().from(stockItems)))

export const holdRows = (database: Database) =>
  database.transaction((tx) => tx.rows(query.select().from(stockHolds).orderBy(asc(stockHolds.holdId))))
