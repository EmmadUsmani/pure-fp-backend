import { eq } from "drizzle-orm"
import { describe, expect, it } from "vitest"
import { orders } from "../../modules/orders/index.ts"
import { query, type Tx } from "@pure-fp-backend/framework/db"
import { useDatabase } from "../testkit/database.fixtures.ts"

const database = useDatabase()

const insertOrder = (tx: Tx, id: string) =>
  tx.execute(query.insert(orders).values({ id, status: "pending", lines: [], totalCents: 1, holdIds: [] }))

const orderIds = () =>
  database.transaction(async (tx) => (await tx.rows(query.select({ id: orders.id }).from(orders))).map(({ id }) => id))

describe("transaction", () => {
  it("commits what work wrote and returns its value", async () => {
    const value = await database.transaction(async (tx) => {
      await insertOrder(tx, "o1")
      await insertOrder(tx, "o2")
      return "done"
    })

    expect(value).toBe("done")
    expect((await orderIds()).sort()).toEqual(["o1", "o2"])
  })

  it("sees its own writes and keeps them from other transactions until commit", async () => {
    await database.transaction(async (tx) => {
      await insertOrder(tx, "o1")
      expect(await tx.rows(query.select().from(orders).where(eq(orders.id, "o1")))).toHaveLength(1)
      expect(await orderIds()).toEqual([])
    })
    expect(await orderIds()).toEqual(["o1"])
  })

  it("rolls back and rethrows the same error when work throws", async () => {
    const boom = new Error("boom")

    await expect(
      database.transaction(async (tx) => {
        await insertOrder(tx, "o1")
        throw boom
      }),
    ).rejects.toBe(boom)

    expect(await orderIds()).toEqual([])
  })

  it("rolls back and rejects when a statement fails, and stays usable afterwards", async () => {
    await expect(
      database.transaction(async (tx) => {
        await insertOrder(tx, "o1")
        await insertOrder(tx, "o1")
      }),
    ).rejects.toMatchObject({ _tag: "SqlError" })

    expect(await orderIds()).toEqual([])
    await database.transaction((tx) => insertOrder(tx, "o2"))
    expect(await orderIds()).toEqual(["o2"])
  })
})
