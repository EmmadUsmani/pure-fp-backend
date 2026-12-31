import { err, ok } from "@pure-fp-backend/framework"
import { and, eq } from "drizzle-orm"
import { combineHandlers, type Handlers } from "@pure-fp-backend/framework/runtime"
import { dbHandler } from "@pure-fp-backend/framework/dedup"
import { query, type Database, type Tx } from "@pure-fp-backend/framework/db"
import type { OrderId } from "../../shared/brand.pure.ts"
import { LoadOrder, SaveOrder } from "./requests.pure.ts"
import { orderFromRow, orderToRow } from "./db.mapper.ts"
import { valueOrThrow } from "../../shared/corruptRow.ts"
import { writeOutbox } from "@pure-fp-backend/framework/outbox"
import { orders } from "./db.schema.ts"

const currentVersion = async (tx: Tx, orderId: OrderId): Promise<number> => {
  const [row] = await tx.rows(query.select({ version: orders.version }).from(orders).where(eq(orders.id, orderId)))
  return row?.version ?? 0
}

/**
 * Orders in Postgres, with the same behaviour as `memoryOrderStore`. Every call runs through `dbHandler`,
 * so a repeated idempotency key returns the first call's result. `Load` rejects on a corrupt row (an
 * infrastructure fault the runtime retries and reports as `Unavailable`), never a domain outcome.
 */
export const dbOrderStore = (database: Database): Handlers =>
  combineHandlers(
    dbHandler(LoadOrder, database, async ({ orderId }, tx) => {
      const [row] = await tx.rows(query.select().from(orders).where(eq(orders.id, orderId)))
      if (row === undefined) return ok({ order: undefined, version: 0 })
      return ok({ order: valueOrThrow(orderFromRow(row)), version: row.version })
    }),
    dbHandler(SaveOrder, database, async ({ order, expectedVersion, events }, tx, { idempotencyKey }) => {
      const row = orderToRow(order, expectedVersion + 1)
      // Version 0 means "must not exist yet"; anything else must still be at the version the caller loaded.
      const written =
        expectedVersion === 0
          ? await tx.rows(query.insert(orders).values(row).onConflictDoNothing().returning({ version: orders.version }))
          : await tx.rows(
              query
                .update(orders)
                .set(row)
                .where(and(eq(orders.id, order.id), eq(orders.version, expectedVersion)))
                .returning({ version: orders.version }),
            )
      if (written.length === 0) {
        return err({ tag: "VersionConflict", expected: expectedVersion, actual: await currentVersion(tx, order.id) })
      }
      await writeOutbox(tx, { aggregatetype: "order", aggregateid: order.id, aggregateVersion: row.version, idempotencyKey, events })
      return ok({ version: row.version })
    }),
  )
