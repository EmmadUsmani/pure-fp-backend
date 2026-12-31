import { and, count, eq, sql } from "drizzle-orm"
import { describe, expect, it } from "vitest"
import { orders } from "../../modules/orders/index.ts"
import { stockHolds } from "../../modules/inventory/index.ts"
import { outbox } from "@pure-fp-backend/framework/outbox"
import { query } from "@pure-fp-backend/framework/db"
import { useDatabase } from "../testkit/database.fixtures.ts"

const database = useDatabase()

const newOrder = (id: string, overrides: Partial<typeof orders.$inferInsert> = {}): typeof orders.$inferInsert => ({
  id,
  status: "pending",
  lines: [{ sku: "WIDGET", quantity: 2 }],
  totalCents: 4200,
  holdIds: ["h1", "h2"],
  ...overrides,
})

describe("rows and execute", () => {
  it("inserts, selects and counts affected rows", async () => {
    const result = await database.transaction(async (tx) => {
      const inserted = await tx.execute(query.insert(orders).values([newOrder("o1"), newOrder("o2")]))
      const updated = await tx.execute(query.update(orders).set({ status: "paid" }).where(eq(orders.id, "o1")))
      const missed = await tx.execute(query.update(orders).set({ status: "paid" }).where(eq(orders.id, "nope")))
      const selected = await tx.rows(query.select().from(orders).orderBy(orders.id))
      const deleted = await tx.execute(query.delete(orders).where(eq(orders.id, "o2")))
      return { inserted, updated, missed, deleted, selected }
    })

    expect(result).toMatchObject({ inserted: 2, updated: 1, missed: 0, deleted: 1 })
    expect(result.selected).toEqual([
      {
        id: "o1",
        status: "paid",
        lines: [{ sku: "WIDGET", quantity: 2 }],
        totalCents: 4200,
        holdIds: ["h1", "h2"],
        chargeId: null,
        shipmentId: null,
        cancelReason: null,
        cancelledFrom: null,
        version: 0,
      },
      expect.objectContaining({ id: "o2", status: "pending" }),
    ])
  })

  it("round-trips jsonb with snake_case keys, text[], uuid and timestamptz", async () => {
    const id = crypto.randomUUID()
    const payload = { order_id: "o1", total_cents: 4200, nested: { snake_key: [1, 2] } }
    await database.transaction((tx) =>
      tx.execute(query.insert(outbox).values({ id, aggregatetype: "order", aggregateid: "o1", type: "OrderCreated", payload })),
    )
    await database.transaction((tx) => tx.execute(query.insert(orders).values(newOrder("o1", { holdIds: [] }))))

    const [row] = await database.transaction((tx) => tx.rows(query.select().from(outbox)))
    expect(row).toEqual({
      id,
      aggregatetype: "order",
      aggregateid: "o1",
      type: "OrderCreated",
      payload,
      createdAt: expect.any(Date) as Date,
      sentAt: null,
    })
    const [order] = await database.transaction((tx) => tx.rows(query.select({ holdIds: orders.holdIds }).from(orders)))
    expect(order).toEqual({ holdIds: [] })
  })

  it("maps a select list by position, including expressions and aggregates", async () => {
    await database.transaction((tx) => tx.execute(query.insert(orders).values([newOrder("o1"), newOrder("o2")])))
    const [row] = await database.transaction((tx) =>
      tx.rows(query.select({ total: sql<number>`sum(${orders.totalCents})::int`, n: sql<number>`count(*)::int` }).from(orders)),
    )
    expect(row).toEqual({ total: 8400, n: 2 })
  })

  it("returns int8 aggregates as bigint, so they must be cast in SQL", async () => {
    await database.transaction((tx) => tx.execute(query.insert(orders).values(newOrder("o1"))))
    const [row] = await database.transaction((tx) => tx.rows(query.select({ n: count() }).from(orders)))
    expect(row).toEqual({ n: 1n })
  })

  it("maps joins: flat, nested and outer with a null side", async () => {
    await database.transaction(async (tx) => {
      await tx.execute(query.insert(orders).values([newOrder("o1"), newOrder("o2")]))
      await tx.execute(
        query.insert(stockHolds).values([
          { sku: "WIDGET", holdId: "h1", orderId: "o1", quantity: 2, state: "active" },
          { sku: "GADGET", holdId: "h2", orderId: "o1", quantity: 1, state: "released" },
        ]),
      )
    })

    const flat = await database.transaction((tx) =>
      tx.rows(
        query
          .select({ orderId: orders.id, total: orders.totalCents, sku: stockHolds.sku, held: stockHolds.quantity })
          .from(orders)
          .innerJoin(stockHolds, eq(stockHolds.orderId, orders.id))
          .orderBy(stockHolds.sku),
      ),
    )
    expect(flat).toEqual([
      { orderId: "o1", total: 4200, sku: "GADGET", held: 1 },
      { orderId: "o1", total: 4200, sku: "WIDGET", held: 2 },
    ])

    const nested = await database.transaction((tx) =>
      tx.rows(
        query
          .select()
          .from(orders)
          .innerJoin(stockHolds, eq(stockHolds.orderId, orders.id))
          .where(eq(stockHolds.holdId, "h1")),
      ),
    )
    expect(nested).toEqual([
      {
        orders: expect.objectContaining({ id: "o1", holdIds: ["h1", "h2"] }) as unknown,
        stock_holds: { sku: "WIDGET", holdId: "h1", orderId: "o1", quantity: 2, state: "active" },
      },
    ])

    const outer = await database.transaction((tx) =>
      tx.rows(
        query
          .select()
          .from(orders)
          .leftJoin(stockHolds, eq(stockHolds.orderId, orders.id))
          .where(eq(orders.id, "o2")),
      ),
    )
    expect(outer).toEqual([{ orders: expect.objectContaining({ id: "o2" }) as unknown, stock_holds: null }])
  })

  it("returns rows from INSERT and UPDATE ... RETURNING, empty when a version check fails", async () => {
    const inserted = await database.transaction((tx) =>
      tx.rows(query.insert(orders).values(newOrder("o1")).returning({ id: orders.id, version: orders.version })),
    )
    expect(inserted).toEqual([{ id: "o1", version: 0 }])

    const bump = (expected: number) =>
      database.transaction((tx) =>
        tx.rows(
          query
            .update(orders)
            .set({ status: "paid", version: sql`${orders.version} + 1` })
            .where(and(eq(orders.id, "o1"), eq(orders.version, expected)))
            .returning({ id: orders.id, version: orders.version }),
        ),
      )
    expect(await bump(0)).toEqual([{ id: "o1", version: 1 }])
    expect(await bump(0)).toEqual([])
  })
})
