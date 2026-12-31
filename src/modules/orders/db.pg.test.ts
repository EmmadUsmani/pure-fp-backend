import type { IdempotencyKey, RequestDefinition } from "@pure-fp-backend/framework"
import { describe, expect, it } from "vitest"
import { pgOrderStore } from "./db.ts"
import { outboxEventId, writeOutbox } from "@pure-fp-backend/framework/outbox"
import { orders } from "./db.schema.ts"
import { processedRequests } from "@pure-fp-backend/framework/dedup"
import { query } from "@pure-fp-backend/framework/db"
import type { HandlerContext } from "@pure-fp-backend/framework/runtime"
import { LoadOrder, SaveOrder } from "./requests.pure.ts"
import type { OrderEvent } from "./types.pure.ts"
import { cancelledFromPending, lines, o1, pending, total } from "./orders.fixtures.ts"
import { orderRows, outboxRows, outboxEvents } from "../../app/testkit/rows.fixtures.ts"
import { useDatabase } from "../../app/testkit/database.fixtures.ts"
import { orderStoreContract } from "./orderStoreContract.fixtures.ts"

const database = useDatabase()
const handlers = pgOrderStore(database)

const placed: OrderEvent = { type: "OrderPlaced", orderId: o1, lines, totalCents: total }
const cancelled: OrderEvent = { type: "OrderCancelled", reason: "customer" }

const call = <P, E, A>(definition: RequestDefinition<string, P, E, A>, payload: P, key: string) =>
  (handlers[definition.type] as unknown as (payload: P, context: HandlerContext) => Promise<unknown>)(payload, {
    workflowId: "wf",
    path: "0",
    idempotencyKey: key as IdempotencyKey,
    signal: new AbortController().signal,
  })

describe("pgOrderStore outbox", () => {
  it("writes one outbox row per event in the save's transaction, with ids derived from the step key", async () => {
    await call(SaveOrder, { order: pending, expectedVersion: 0, events: [placed, cancelled] }, "wf/2")

    const rows = await outboxRows(database)
    expect(rows).toMatchObject([
      { id: outboxEventId("wf/2", 0), aggregatetype: "order", aggregateid: o1, type: "OrderPlaced", payload: placed, sentAt: null },
      { id: outboxEventId("wf/2", 1), aggregatetype: "order", aggregateid: o1, type: "OrderCancelled", payload: cancelled, sentAt: null },
    ])
    // The payload is the event itself, plus the version the save gave the order.
    expect(rows.map(({ payload }) => payload)).toEqual([
      { ...placed, aggregateVersion: 1 },
      { ...cancelled, aggregateVersion: 1 },
    ])
    expect(rows[0]?.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(await orderRows(database)).toMatchObject([{ id: o1, status: "pending", version: 1 }])
  })

  it("writes no outbox row, and changes no order, when the save conflicts", async () => {
    await call(SaveOrder, { order: pending, expectedVersion: 0, events: [placed] }, "wf/1")

    const conflict = await call(SaveOrder, { order: cancelledFromPending, expectedVersion: 0, events: [cancelled] }, "wf/2")

    expect(conflict).toEqual({ ok: false, error: { tag: "VersionConflict", expected: 0, actual: 1 } })
    expect((await outboxRows(database)).map(({ type }) => type)).toEqual(["OrderPlaced"])
    expect(await orderRows(database)).toMatchObject([{ status: "pending", version: 1 }])
  })

  it("rolls the order back when its outbox write fails", async () => {
    const circular: Record<string, unknown> = {}
    circular.self = circular
    const badEvent = { type: "OrderCancelled", reason: circular } as unknown as OrderEvent

    await expect(call(SaveOrder, { order: pending, expectedVersion: 0, events: [badEvent] }, "wf/1")).rejects.toThrow()

    expect(await orderRows(database)).toEqual([])
    expect(await outboxRows(database)).toEqual([])
  })

  it("saves once and writes one set of outbox rows when the same step runs twice", async () => {
    const save = { order: pending, expectedVersion: 0, events: [placed] }

    const first = await call(SaveOrder, save, "wf/1")
    const second = await call(SaveOrder, save, "wf/1")

    expect(first).toEqual({ ok: true, value: { version: 1 } })
    expect(second).toEqual(first)
    expect(await outboxRows(database)).toHaveLength(1)
    expect(await orderRows(database)).toMatchObject([{ version: 1 }])
  })

  it("cannot duplicate events even if a step is written twice without dedup", async () => {
    const write = () =>
      database.transaction((tx) =>
        writeOutbox(tx, { aggregatetype: "order", aggregateid: o1, idempotencyKey: "wf/1", events: [placed, cancelled] }),
      )

    await write()
    await write()

    expect(await outboxRows(database)).toHaveLength(2)
  })

  it("keeps events of different steps apart", async () => {
    await call(SaveOrder, { order: pending, expectedVersion: 0, events: [placed] }, "wf/1")
    await call(SaveOrder, { order: cancelledFromPending, expectedVersion: 1, events: [cancelled] }, "wf/2")

    expect((await outboxRows(database)).map(({ type }) => type)).toEqual(["OrderPlaced", "OrderCancelled"])
  })

  it("stamps each event with the version its save gave the order, one more than the one before", async () => {
    await call(SaveOrder, { order: pending, expectedVersion: 0, events: [placed] }, "wf/1")
    await call(SaveOrder, { order: cancelledFromPending, expectedVersion: 1, events: [cancelled] }, "wf/2")

    expect((await outboxRows(database)).map(({ type, payload }) => [type, (payload as { aggregateVersion: number }).aggregateVersion])).toEqual([
      ["OrderPlaced", 1],
      ["OrderCancelled", 2],
    ])
  })

  it("leaves the payload as the event when the writer is given no version", async () => {
    await database.transaction((tx) => writeOutbox(tx, { aggregatetype: "order", aggregateid: o1, idempotencyKey: "wf/1", events: [placed] }))

    expect((await outboxRows(database)).map(({ payload }) => payload)).toEqual([placed])
  })
})

describe("pgOrderStore corrupt rows", () => {
  const insertRaw = (overrides: Partial<typeof orders.$inferInsert>) =>
    database.transaction((tx) =>
      tx.execute(
        query.insert(orders).values({ id: "bad-1", status: "pending", lines, totalCents: 1, holdIds: [], ...overrides }),
      ),
    )

  it.each([
    ["an unknown status", { status: "refunded" }],
    ["a paid order without a charge", { status: "paid", holdIds: ["h-1"] }],
    ["a negative total", { totalCents: -5 }],
    ["lines that are not order lines", { lines: [{ sku: 1 }] }],
  ])("rejects a Load of %s, naming the table and the key, instead of answering", async (_name, overrides) => {
    await insertRaw(overrides)

    await expect(call(LoadOrder, { orderId: "bad-1" as typeof o1 }, "wf/1")).rejects.toThrow(/corrupt row orders\/bad-1: /)
  })

  it("does not store the failed Load as a result, so a retry runs again", async () => {
    await insertRaw({ status: "refunded" })
    await expect(call(LoadOrder, { orderId: "bad-1" as typeof o1 }, "wf/1")).rejects.toThrow()
    expect(await database.transaction((tx) => tx.rows(query.select().from(processedRequests)))).toEqual([])
  })
})

describe("postgres adapters", () => {
  orderStoreContract(() => ({
    handlers: pgOrderStore(database),
    events: outboxEvents<OrderEvent>(database, "order"),
  }))
})
