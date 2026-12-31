import { err, ok } from "@pure-fp-backend/framework"
import { and, eq, notInArray, sql } from "drizzle-orm"
import { combineHandlers, type Handlers } from "@pure-fp-backend/framework/runtime"
import { dbHandler } from "@pure-fp-backend/framework/dedup"
import { query, type Database, type Tx } from "@pure-fp-backend/framework/db"
import type { Sku } from "../../shared/brand.pure.ts"
import { emptyStock } from "./stock.pure.ts"
import { LoadStock, SaveStock } from "./requests.pure.ts"
import { stockFromRows, stockToRows, type StockHoldRow } from "./db.mapper.ts"
import { valueOrThrow } from "../../shared/corruptRow.ts"
import { writeOutbox } from "@pure-fp-backend/framework/outbox"
import { stockHolds, stockItems } from "./db.schema.ts"

const currentVersion = async (tx: Tx, sku: Sku): Promise<number> => {
  const [row] = await tx.rows(query.select({ version: stockItems.version }).from(stockItems).where(eq(stockItems.sku, sku)))
  return row?.version ?? 0
}

const isActive = ({ state }: StockHoldRow) => state === "active"

/**
 * Makes the stored holds of `sku` equal `holds`. An active hold is written in full; a settled one only
 * changes its state, because the domain no longer knows the order and quantity that are already stored.
 */
const replaceHolds = async (tx: Tx, sku: Sku, holds: readonly StockHoldRow[]): Promise<void> => {
  const target = [stockHolds.sku, stockHolds.holdId]
  const active = holds.filter(isActive)
  const settled = holds.filter((hold) => !isActive(hold))
  if (active.length > 0) {
    await tx.execute(
      query
        .insert(stockHolds)
        .values(active)
        .onConflictDoUpdate({
          target,
          set: { orderId: sql`excluded.order_id`, quantity: sql`excluded.quantity`, state: sql`excluded.state` },
        }),
    )
  }
  if (settled.length > 0) {
    await tx.execute(
      query.insert(stockHolds).values(settled).onConflictDoUpdate({ target, set: { state: sql`excluded.state` } }),
    )
  }
  await tx.execute(
    query
      .delete(stockHolds)
      .where(
        holds.length === 0
          ? eq(stockHolds.sku, sku)
          : and(eq(stockHolds.sku, sku), notInArray(stockHolds.holdId, holds.map(({ holdId }) => holdId))),
      ),
  )
}

/**
 * Stock in Postgres, with the same behaviour as `memoryStockStore`: one `stock_items` row per SKU plus one
 * `stock_holds` row per hold. Holds come back ordered by hold id; nothing in the domain depends on their order.
 * Every call runs through `dbHandler`. `Load` rejects on a corrupt row (an infrastructure fault, not a domain outcome).
 */
export const pgStockStore = (database: Database): Handlers =>
  combineHandlers(
    dbHandler(LoadStock, database, async ({ sku }, tx) => {
      const [itemRow] = await tx.rows(query.select().from(stockItems).where(eq(stockItems.sku, sku)))
      if (itemRow === undefined) return ok({ item: emptyStock(sku), version: 0 })
      const holdRows = await tx.rows(query.select().from(stockHolds).where(eq(stockHolds.sku, sku)).orderBy(stockHolds.holdId))
      return ok({ item: valueOrThrow(stockFromRows(itemRow, holdRows)), version: itemRow.version })
    }),
    dbHandler(SaveStock, database, async ({ item, expectedVersion, events }, tx, { idempotencyKey }) => {
      const rows = stockToRows(item, expectedVersion + 1)
      // Version 0 means "must not exist yet"; anything else must still be at the version the caller loaded.
      const written =
        expectedVersion === 0
          ? await tx.rows(query.insert(stockItems).values(rows.item).onConflictDoNothing().returning({ version: stockItems.version }))
          : await tx.rows(
              query
                .update(stockItems)
                .set(rows.item)
                .where(and(eq(stockItems.sku, item.sku), eq(stockItems.version, expectedVersion)))
                .returning({ version: stockItems.version }),
            )
      if (written.length === 0) {
        return err({ tag: "VersionConflict", expected: expectedVersion, actual: await currentVersion(tx, item.sku) })
      }
      await replaceHolds(tx, item.sku, rows.holds)
      await writeOutbox(tx, { aggregatetype: "stock", aggregateid: item.sku, idempotencyKey, events })
      return ok({ version: rows.item.version })
    }),
  )
