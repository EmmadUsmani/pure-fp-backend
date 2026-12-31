import { readdirSync, readFileSync } from "node:fs"
import { asc, eq, sql } from "drizzle-orm"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"
import { articleFromRow } from "../../../../examples/codegen-demo/article/db.mapper.ts"
import { dbArticleStore } from "../../../../examples/codegen-demo/article/db.ts"
import { LoadArticle, SaveArticle } from "../../../../examples/codegen-demo/article/requests.pure.ts"
import { dbCustomerStore } from "../../../../examples/codegen-demo/customer/db.ts"
import { customerModule } from "../../../../examples/codegen-demo/customer/module.ts"
import { LoadCustomer, SaveCustomer } from "../../../../examples/codegen-demo/customer/requests.pure.ts"
import { articles } from "../../../../examples/codegen-demo/article/db.schema.ts"
import { customers } from "../../../../examples/codegen-demo/customer/db.schema.ts"
import { outbox } from "../outbox/index.ts"
import { createDatabase, defaultDatabaseUrl, query } from "../db/index.ts"
import { processedRequests } from "../dedup/index.ts"
import { createBackend, dbDriver } from "../module/index.ts"
import { invoker } from "../testing/index.ts"
import { ada, customerStoreContract } from "./customerStoreContract.fixtures.ts"
import { demoDirectory } from "./demo.fixtures.ts"

// Needs Postgres: `DATABASE_URL=postgres://… pnpm test:pg`.
const database = createDatabase({ url: process.env.DATABASE_URL ?? defaultDatabaseUrl })

const rawStatement = (text: string) => ({ toSQL: () => ({ sql: text, params: [] }) })

/**
 * The demo tables are created from their drizzle-kit migration, not through the migrator: the migrator
 * numbers every app's migrations from 0000 in one table, so it would clash with the example app's own.
 */
const createDemoTables = async (): Promise<void> => {
  const [migration] = readdirSync(`${demoDirectory}migrations`).filter((file) => file.endsWith(".sql"))
  const statements = readFileSync(`${demoDirectory}migrations/${migration}`, "utf8").split("--> statement-breakpoint")
  await database.transaction(async (tx) => {
    await tx.execute(rawStatement('DROP TABLE IF EXISTS "customers", "articles"'))
    for (const statement of statements) await tx.execute(rawStatement(statement))
  })
}

beforeAll(async () => {
  await database.migrate()
  await createDemoTables()
})
beforeEach(() =>
  database.transaction(async (tx) => {
    for (const table of [outbox, customers, articles, processedRequests]) await tx.execute(query.delete(table))
  }),
)
afterAll(() => database.close())

const outboxFor = (aggregatetype: string) =>
  database.transaction((tx) =>
    tx.rows(
      query
        .select({ aggregateid: outbox.aggregateid, type: outbox.type, payload: outbox.payload, sentAt: outbox.sentAt })
        .from(outbox)
        .where(eq(outbox.aggregatetype, aggregatetype))
        .orderBy(asc(outbox.createdAt)),
    ),
  )

describe("the generated database store", () => {
  customerStoreContract(() => ({
    handlers: dbCustomerStore(database),
    events: async () =>
      (await outboxFor("customer")).map(({ payload }) =>
        Object.fromEntries(Object.entries(payload as object).filter(([key]) => key !== "aggregateVersion")) as { readonly type: string },
      ),
  }))

  it("is wired into a backend by the generated module manifest", async () => {
    const { handlers } = createBackend({ modules: [customerModule], driver: dbDriver({ database }) })
    await invoker(handlers)(SaveCustomer, { customer: ada, expectedVersion: 0, events: [] })
    expect(await database.transaction((tx) => tx.rows(query.select({ id: customers.id }).from(customers)))).toEqual([{ id: "c-1" }])
  })

  it("writes the row, and one outbox row per event stamped with the new version, in one transaction", async () => {
    const call = invoker(dbCustomerStore(database))
    await call(SaveCustomer, { customer: ada, expectedVersion: 0, events: [{ type: "CustomerSignedUp" }, { type: "CustomerWelcomed" }] })
    await call(SaveCustomer, { customer: { ...ada, tier: "gold" }, expectedVersion: 1, events: [{ type: "CustomerUpgraded" }] })

    expect(await outboxFor("customer")).toEqual([
      { aggregateid: "c-1", type: "CustomerSignedUp", payload: { type: "CustomerSignedUp", aggregateVersion: 1 }, sentAt: null },
      { aggregateid: "c-1", type: "CustomerWelcomed", payload: { type: "CustomerWelcomed", aggregateVersion: 1 }, sentAt: null },
      { aggregateid: "c-1", type: "CustomerUpgraded", payload: { type: "CustomerUpgraded", aggregateVersion: 2 }, sentAt: null },
    ])
    const [row] = await database.transaction((tx) => tx.rows(query.select().from(customers)))
    expect(row).toMatchObject({ id: "c-1", tier: "gold", version: 2, signedUpAt: new Date(ada.signedUpAt) })
  })

  it("writes no outbox row and keeps the stored row when a save conflicts", async () => {
    const call = invoker(dbCustomerStore(database))
    await call(SaveCustomer, { customer: ada, expectedVersion: 0, events: [{ type: "CustomerSignedUp" }] })

    const stale = await call(SaveCustomer, { customer: { ...ada, name: "Other" }, expectedVersion: 0, events: [{ type: "CustomerRenamed" }] })

    expect(stale).toEqual({ ok: false, error: { tag: "VersionConflict", expected: 0, actual: 1 } })
    expect((await outboxFor("customer")).map(({ type }) => type)).toEqual(["CustomerSignedUp"])
    expect(await call(LoadCustomer, { id: "c-1" })).toEqual({ ok: true, value: { customer: ada, version: 1 } })
  })

  it("rejects a Load of a corrupt row instead of answering", async () => {
    const call = invoker(dbCustomerStore(database))
    await call(SaveCustomer, { customer: ada, expectedVersion: 0, events: [] })
    await database.transaction((tx) => tx.execute(query.update(customers).set({ tier: sql`'platinum'` }).where(eq(customers.id, "c-1"))))

    await expect(call(LoadCustomer, { id: "c-1" })).rejects.toThrow("corrupt row customers/c-1: tier: expected one of standard, gold")
  })

  it("stores a table keyed by a database-assigned number, and conflicts on it too", async () => {
    const call = invoker(dbArticleStore(database))
    const article = { id: 41, title: "T", rating: 3.5, scores: [1, 2], publishedAt: "2026-05-06T00:00:00.000Z" }

    expect(await call(SaveArticle, { article, expectedVersion: 0, events: [{ type: "ArticlePublished" }] })).toEqual({ ok: true, value: { version: 1 } })
    expect(await call(LoadArticle, { id: 41 })).toEqual({ ok: true, value: { article, version: 1 } })
    expect(await call(SaveArticle, { article, expectedVersion: 0, events: [] })).toEqual({
      ok: false,
      error: { tag: "VersionConflict", expected: 0, actual: 1 },
    })
    expect(await outboxFor("article")).toMatchObject([{ aggregateid: "41", type: "ArticlePublished" }])
    const [stored] = await database.transaction((tx) => tx.rows(query.select().from(articles)))
    expect(stored && articleFromRow(stored)).toEqual({ ok: true, value: article })
  })
})
