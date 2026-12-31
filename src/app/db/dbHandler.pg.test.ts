import {
  defineRequest,
  err,
  ok,
  type IdempotencyKey,
  type RequestDefinition,
  type Result,
} from "@pure-fp-backend/framework"
import { eq } from "drizzle-orm"
import { describe, expect, it } from "vitest"
import { orders } from "../../modules/orders/index.ts"
import { cleanupProcessedRequests, dbHandler, processedRequests } from "@pure-fp-backend/framework/dedup"
import { query, type Tx } from "@pure-fp-backend/framework/db"
import type { HandlerContext, Handlers } from "@pure-fp-backend/framework/runtime"
import { useDatabase } from "../testkit/database.fixtures.ts"

type Placed = { readonly orderId: string; readonly totalCents: number }
type Declined = { readonly tag: "Declined"; readonly orderId: string }

const PlaceOrder = defineRequest<Placed, Declined, { readonly placed: string }>()("PgTestPlaceOrder")

const database = useDatabase()

const contextFor = (key: string): HandlerContext => ({
  workflowId: "wf",
  path: "0",
  idempotencyKey: key as IdempotencyKey,
  signal: new AbortController().signal,
})

/** Calls the handler registered for `definition`, the way the interpreter does. */
const invoke = <P, E, A>(
  handlers: Handlers,
  definition: RequestDefinition<string, P, E, A>,
  payload: P,
  key: string,
): Promise<Result<E, A>> => {
  const run = handlers[definition.type] as unknown as (payload: P, context: HandlerContext) => Promise<Result<E, A>>
  return run(payload, contextFor(key))
}

const insertOrder = ({ orderId, totalCents }: Placed, tx: Tx) =>
  tx.execute(query.insert(orders).values({ id: orderId, status: "pending", lines: [], totalCents, holdIds: [] }))

/** Counts its calls; declines orders over 10_000 cents; `pause` holds a call open to force an overlap. */
const placeOrderHandlers = (options: { readonly pause?: number } = {}) => {
  const calls: Placed[] = []
  const handlers = dbHandler(PlaceOrder, database, async (payload, tx) => {
    calls.push(payload)
    if (options.pause) await new Promise((resolve) => setTimeout(resolve, options.pause))
    await insertOrder(payload, tx)
    return payload.totalCents > 10_000 ? err({ tag: "Declined", orderId: payload.orderId } as const) : ok({ placed: payload.orderId })
  })
  return { handlers, calls }
}

const orderIds = () =>
  database.transaction(async (tx) => (await tx.rows(query.select({ id: orders.id }).from(orders))).map(({ id }) => id))

const processed = () =>
  database.transaction((tx) =>
    tx.rows(
      query
        .select({ key: processedRequests.idempotencyKey, type: processedRequests.requestType, result: processedRequests.result })
        .from(processedRequests),
    ),
  )

describe("dbHandler", () => {
  it("runs the first call and stores its result with its writes", async () => {
    const { handlers, calls } = placeOrderHandlers()

    const result = await invoke(handlers, PlaceOrder, { orderId: "o1", totalCents: 500 }, "key-1")

    expect(result).toEqual(ok({ placed: "o1" }))
    expect(calls).toHaveLength(1)
    expect(await orderIds()).toEqual(["o1"])
    expect(await processed()).toEqual([{ key: "key-1", type: "PgTestPlaceOrder", result: { ok: true, value: { placed: "o1" } } }])
  })

  it("returns the stored result without running again, even when the payload differs", async () => {
    const { handlers, calls } = placeOrderHandlers()
    const first = await invoke(handlers, PlaceOrder, { orderId: "o1", totalCents: 500 }, "key-1")

    const second = await invoke(handlers, PlaceOrder, { orderId: "other", totalCents: 999 }, "key-1")

    expect(second).toEqual(first)
    expect(calls).toEqual([{ orderId: "o1", totalCents: 500 }])
    expect(await orderIds()).toEqual(["o1"])
  })

  it("stores and replays a domain failure", async () => {
    const { handlers, calls } = placeOrderHandlers()
    const declined = err({ tag: "Declined", orderId: "o1" })

    expect(await invoke(handlers, PlaceOrder, { orderId: "o1", totalCents: 20_000 }, "key-1")).toEqual(declined)
    expect(await invoke(handlers, PlaceOrder, { orderId: "o1", totalCents: 20_000 }, "key-1")).toEqual(declined)
    expect(calls).toHaveLength(1)
  })

  it("keeps different idempotency keys apart", async () => {
    const { handlers, calls } = placeOrderHandlers()

    await invoke(handlers, PlaceOrder, { orderId: "o1", totalCents: 1 }, "key-1")
    await invoke(handlers, PlaceOrder, { orderId: "o2", totalCents: 1 }, "key-2")

    expect(calls).toHaveLength(2)
    expect((await orderIds()).sort()).toEqual(["o1", "o2"])
  })

  it("rolls back the domain write and the dedup row when run throws, so a retry runs again", async () => {
    const calls: string[] = []
    const failing = dbHandler(PlaceOrder, database, async (payload, tx) => {
      calls.push("failing")
      await insertOrder(payload, tx)
      throw new Error("crashed after writing")
    })
    await expect(invoke(failing, PlaceOrder, { orderId: "o1", totalCents: 1 }, "key-1")).rejects.toThrow("crashed after writing")
    expect(await orderIds()).toEqual([])
    expect(await processed()).toEqual([])

    const { handlers, calls: retried } = placeOrderHandlers()
    expect(await invoke(handlers, PlaceOrder, { orderId: "o1", totalCents: 1 }, "key-1")).toEqual(ok({ placed: "o1" }))

    expect(calls).toHaveLength(1)
    expect(retried).toHaveLength(1)
    expect(await orderIds()).toEqual(["o1"])
  })

  it("runs once when two duplicate calls overlap", async () => {
    const { handlers, calls } = placeOrderHandlers({ pause: 150 })

    const results = await Promise.all([
      invoke(handlers, PlaceOrder, { orderId: "o1", totalCents: 1 }, "key-1"),
      invoke(handlers, PlaceOrder, { orderId: "o1", totalCents: 1 }, "key-1"),
    ])

    expect(results).toEqual([ok({ placed: "o1" }), ok({ placed: "o1" })])
    expect(calls).toHaveLength(1)
    expect(await orderIds()).toEqual(["o1"])
    expect(await processed()).toHaveLength(1)
  })

  it("lets the second of two overlapping duplicates run when the first fails", async () => {
    let attempts = 0
    const handlers = dbHandler(PlaceOrder, database, async (payload, tx) => {
      attempts += 1
      if (attempts === 1) {
        await new Promise((resolve) => setTimeout(resolve, 150))
        throw new Error("first attempt crashed")
      }
      await insertOrder(payload, tx)
      return ok({ placed: payload.orderId })
    })

    const settled = await Promise.allSettled([
      invoke(handlers, PlaceOrder, { orderId: "o1", totalCents: 1 }, "key-1"),
      invoke(handlers, PlaceOrder, { orderId: "o1", totalCents: 1 }, "key-1"),
    ])

    // Either call may claim the key first; whichever does crashes, and the other then runs.
    expect(settled.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"])
    expect(attempts).toBe(2)
    expect(await orderIds()).toEqual(["o1"])
  })
})

describe("cleanupProcessedRequests", () => {
  it("deletes only the rows created before the cutoff", async () => {
    const { handlers } = placeOrderHandlers()
    await invoke(handlers, PlaceOrder, { orderId: "o1", totalCents: 1 }, "old")
    await invoke(handlers, PlaceOrder, { orderId: "o2", totalCents: 1 }, "recent")
    await database.transaction((tx) =>
      tx.execute(
        query
          .update(processedRequests)
          .set({ createdAt: new Date("2020-01-01T00:00:00Z") })
          .where(eq(processedRequests.idempotencyKey, "old")),
      ),
    )

    expect(await cleanupProcessedRequests(database, new Date("2021-01-01T00:00:00Z"))).toBe(1)
    expect((await processed()).map(({ key }) => key)).toEqual(["recent"])
    expect(await cleanupProcessedRequests(database, new Date("2021-01-01T00:00:00Z"))).toBe(0)
  })
})

describe("dbHandler domain failures", () => {
  it("rolls back the adapter's writes on err, stores the err, and replays it without running again", async () => {
    const { handlers, calls } = placeOrderHandlers()
    const first = await invoke(handlers, PlaceOrder, { orderId: "big", totalCents: 20_000 }, "k-declined")
    expect(first).toEqual(err({ tag: "Declined", orderId: "big" }))
    expect(await orderIds()).toEqual([])

    const retry = await invoke(handlers, PlaceOrder, { orderId: "big", totalCents: 20_000 }, "k-declined")
    expect(retry).toEqual(first)
    expect(calls).toHaveLength(1)
    expect(await processed()).toEqual([{ key: "k-declined", type: "PgTestPlaceOrder", result: first }])
  })
})
