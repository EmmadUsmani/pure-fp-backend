import type { IdempotencyKey, RequestDefinition } from "@pure-fp-backend/framework"
import { describe, expect, it } from "vitest"
import { pgStockStore } from "./db.ts"
import { stockHolds, stockItems } from "./db.schema.ts"
import { outboxEventId } from "@pure-fp-backend/framework/outbox"
import { query } from "@pure-fp-backend/framework/db"
import type { HandlerContext } from "@pure-fp-backend/framework/runtime"
import { LoadStock, SaveStock } from "./requests.pure.ts"
import type { InventoryEvent, StockItem } from "./types.pure.ts"
import { holdId, orderId, quantity, sku } from "./arbitraries.fixtures.ts"
import { holdRows, outboxRows, stockItemRows, outboxEvents } from "../../app/testkit/rows.fixtures.ts"
import { useDatabase } from "../../app/testkit/database.fixtures.ts"
import { stockStoreContract } from "./stockStoreContract.fixtures.ts"

const database = useDatabase()
const handlers = pgStockStore(database)

const hold = { holdId: holdId("h1"), orderId: orderId("o1"), quantity: quantity(2) }
const reserved: StockItem = { sku, onHand: quantity(5), holds: [hold], settled: [] }
const released: StockItem = { sku, onHand: quantity(5), holds: [], settled: [{ holdId: hold.holdId, outcome: "released" }] }
const restocked: InventoryEvent = { type: "Restocked", quantity: quantity(5) }
const reservedEvent: InventoryEvent = { type: "Reserved", hold }
const releasedEvent: InventoryEvent = { type: "Released", holdId: hold.holdId }

const call = <P, E, A>(definition: RequestDefinition<string, P, E, A>, payload: P, key: string) =>
  (handlers[definition.type] as unknown as (payload: P, context: HandlerContext) => Promise<unknown>)(payload, {
    workflowId: "wf",
    path: "0",
    idempotencyKey: key as IdempotencyKey,
    signal: new AbortController().signal,
  })

describe("pgStockStore rows", () => {
  it("writes the item and one row per hold", async () => {
    await call(SaveStock, { item: reserved, expectedVersion: 0, events: [reservedEvent] }, "wf/1")

    expect(await stockItemRows(database)).toEqual([{ sku, onHand: 5, version: 1 }])
    expect(await holdRows(database)).toEqual([{ sku, holdId: "h1", orderId: "o1", quantity: 2, state: "active" }])
  })

  it("keeps the order and quantity of a hold once it is released", async () => {
    await call(SaveStock, { item: reserved, expectedVersion: 0, events: [reservedEvent] }, "wf/1")
    await call(SaveStock, { item: released, expectedVersion: 1, events: [releasedEvent] }, "wf/2")

    expect(await holdRows(database)).toEqual([{ sku, holdId: "h1", orderId: "o1", quantity: 2, state: "released" }])
  })

  it("removes hold rows that the saved item no longer has", async () => {
    await call(SaveStock, { item: reserved, expectedVersion: 0, events: [] }, "wf/1")
    await call(SaveStock, { item: { ...reserved, holds: [] }, expectedVersion: 1, events: [] }, "wf/2")

    expect(await holdRows(database)).toEqual([])
  })

  it("leaves another SKU's holds alone", async () => {
    const other = { ...reserved, sku: sku.replace("1", "2") as typeof sku }
    await call(SaveStock, { item: other, expectedVersion: 0, events: [] }, "wf/1")
    await call(SaveStock, { item: reserved, expectedVersion: 0, events: [] }, "wf/2")
    await call(SaveStock, { item: { ...reserved, holds: [] }, expectedVersion: 1, events: [] }, "wf/3")

    expect((await holdRows(database)).map((row) => row.sku)).toEqual([other.sku])
  })
})

describe("pgStockStore outbox", () => {
  it("writes one outbox row per event, as a stock aggregate keyed by the SKU", async () => {
    await call(SaveStock, { item: reserved, expectedVersion: 0, events: [restocked, reservedEvent] }, "wf/3")

    expect(await outboxRows(database)).toMatchObject([
      { id: outboxEventId("wf/3", 0), aggregatetype: "stock", aggregateid: sku, type: "Restocked", payload: restocked },
      { id: outboxEventId("wf/3", 1), aggregatetype: "stock", aggregateid: sku, type: "Reserved", payload: reservedEvent },
    ])
  })

  it("writes no outbox row, hold or item change when the save conflicts", async () => {
    await call(SaveStock, { item: { ...reserved, holds: [] }, expectedVersion: 0, events: [restocked] }, "wf/1")

    const conflict = await call(SaveStock, { item: reserved, expectedVersion: 0, events: [reservedEvent] }, "wf/2")

    expect(conflict).toEqual({ ok: false, error: { tag: "VersionConflict", expected: 0, actual: 1 } })
    expect((await outboxRows(database)).map(({ type }) => type)).toEqual(["Restocked"])
    expect(await holdRows(database)).toEqual([])
  })

  it("saves once and writes one set of rows when the same step runs twice", async () => {
    const save = { item: reserved, expectedVersion: 0, events: [reservedEvent] }

    const first = await call(SaveStock, save, "wf/1")
    expect(await call(SaveStock, save, "wf/1")).toEqual(first)

    expect(await outboxRows(database)).toHaveLength(1)
    expect(await stockItemRows(database)).toMatchObject([{ version: 1 }])
  })
})

describe("pgStockStore corrupt rows", () => {
  const insertItem = () => database.transaction((tx) => tx.execute(query.insert(stockItems).values({ sku, onHand: 3, version: 1 })))

  it("rejects a Load of an item with a negative onHand, naming the table and the key", async () => {
    await database.transaction((tx) => tx.execute(query.insert(stockItems).values({ sku, onHand: -1, version: 1 })))

    await expect(call(LoadStock, { sku }, "wf/1")).rejects.toThrow(`corrupt row stock_items/${sku}: `)
  })

  it("rejects a Load of an item with an active hold of a negative quantity", async () => {
    await insertItem()
    await database.transaction((tx) =>
      tx.execute(query.insert(stockHolds).values({ sku, holdId: "h1", orderId: "o1", quantity: -2, state: "active" })),
    )

    await expect(call(LoadStock, { sku }, "wf/1")).rejects.toThrow(`corrupt row stock_items/${sku}: quantity`)
  })

  it("rejects a Load of an item with a hold in an unknown state", async () => {
    await insertItem()
    await database.transaction((tx) =>
      tx.execute(query.insert(stockHolds).values({ sku, holdId: "h1", orderId: "o1", quantity: 1, state: "lost" as "active" })),
    )

    await expect(call(LoadStock, { sku }, "wf/1")).rejects.toThrow(`corrupt row stock_items/${sku}: state`)
  })
})

describe("postgres adapters", () => {
  stockStoreContract(() => ({
    handlers: pgStockStore(database),
    events: outboxEvents<InventoryEvent>(database, "stock"),
  }))
})
