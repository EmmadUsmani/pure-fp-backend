import { asc, eq } from "drizzle-orm"
import { describe } from "vitest"
import { pgOrderStore, pgStockStore } from "../../../adapters/pg/index.ts"
import { outbox } from "@pure-fp-backend/framework/adapters/pg"
import { query, type Database } from "@pure-fp-backend/framework/db"
import type { InventoryEvent } from "../../../core/inventory/index.ts"
import type { OrderEvent } from "../../../core/orders/index.ts"
import { orderStoreContract } from "../../contract/orderStoreContract.ts"
import { stockStoreContract } from "../../contract/stockStoreContract.ts"
import { useDatabase } from "../support.ts"

const database = useDatabase()

/** The events of one aggregate type in the outbox, oldest first, without the `aggregateVersion` the writer stamps on an order's. */
const outboxEvents = <E>(db: Database, aggregatetype: "order" | "stock") => async (): Promise<readonly E[]> => {
  const rows = await db.transaction((tx) =>
    tx.rows(query.select({ payload: outbox.payload }).from(outbox).where(eq(outbox.aggregatetype, aggregatetype)).orderBy(asc(outbox.createdAt))),
  )
  return rows.map(({ payload }) => Object.fromEntries(Object.entries(payload as object).filter(([key]) => key !== "aggregateVersion")) as E)
}

describe("postgres adapters", () => {
  orderStoreContract(() => ({
    handlers: pgOrderStore(database),
    events: outboxEvents<OrderEvent>(database, "order"),
  }))

  stockStoreContract(() => ({
    handlers: pgStockStore(database),
    events: outboxEvents<InventoryEvent>(database, "stock"),
  }))
})
