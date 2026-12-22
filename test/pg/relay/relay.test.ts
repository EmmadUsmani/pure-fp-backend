import { isNotNull, isNull } from "drizzle-orm"
import { describe, expect, it } from "vitest"
import { memoryEventBus } from "../../../adapters/memory/index.ts"
import { outbox } from "@pure-fp-backend/framework/adapters/pg"
import { query } from "@pure-fp-backend/framework/db"
import type { EventBus, OutboxEvent } from "../../../app/relay/eventBus.ts"
import { createRelay } from "../../../app/relay/index.ts"
import { useDatabase } from "../support.ts"

const database = useDatabase()

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`

/** Row `n` is created `n` seconds after the epoch, whatever the order of the inserts. */
const row = (n: number) => ({
  id: uuid(n),
  aggregatetype: "order",
  aggregateid: "o1",
  type: "OrderPlaced",
  payload: { n },
  createdAt: new Date(n * 1000),
})

const insertRows = (...rows: readonly ReturnType<typeof row>[]) =>
  database.transaction((tx) => tx.execute(query.insert(outbox).values([...rows])))

const idsWhere = (sentAt: typeof isNull | typeof isNotNull) =>
  database.transaction(async (tx) =>
    (await tx.rows(query.select({ id: outbox.id }).from(outbox).where(sentAt(outbox.sentAt)))).map(({ id }) => id).sort(),
  )
const unsentIds = () => idsWhere(isNull)
const sentIds = () => idsWhere(isNotNull)

const idsOf = (events: readonly OutboxEvent[]) => events.map(({ id }) => id)

/** A bus that rejects the events with these ids. */
const rejecting = (rejected: ReadonlySet<string>, bus: EventBus): EventBus => ({
  publish: (event) => (rejected.has(event.id) ? Promise.reject(new Error("rejected")) : bus.publish(event)),
})

const sleep = (millis: number) => new Promise((resolve) => setTimeout(resolve, millis))

const eventually = async (condition: () => boolean, withinMillis = 5000) => {
  const deadline = Date.now() + withinMillis
  while (!condition() && Date.now() < deadline) await sleep(10)
  expect(condition()).toBe(true)
}

describe("relay.runOnce", () => {
  it("publishes unsent rows in created_at order and marks them sent", async () => {
    await insertRows(row(3), row(1), row(2))
    const { bus, published } = memoryEventBus()
    const relay = createRelay({ database, bus })

    expect(await relay.runOnce()).toBe(3)

    expect(idsOf(published())).toEqual([uuid(1), uuid(2), uuid(3)])
    expect(published()[0]).toEqual({
      id: uuid(1),
      aggregatetype: "order",
      aggregateid: "o1",
      type: "OrderPlaced",
      payload: { n: 1 },
    })
    expect(await unsentIds()).toEqual([])
    expect(await relay.runOnce()).toBe(0)
    expect(published()).toHaveLength(3)
  })

  it("publishes at most batchSize rows per run", async () => {
    await insertRows(row(1), row(2), row(3), row(4), row(5))
    const { bus, published } = memoryEventBus()
    const relay = createRelay({ database, bus, batchSize: 2 })

    expect(await relay.runOnce()).toBe(2)
    expect(idsOf(published())).toEqual([uuid(1), uuid(2)])
    expect(await relay.runOnce()).toBe(2)
    expect(await relay.runOnce()).toBe(1)
    expect(idsOf(published())).toEqual([uuid(1), uuid(2), uuid(3), uuid(4), uuid(5)])
  })

  it("stops at a rejected publish: the rows before it are sent, it and the later rows stay unsent", async () => {
    await insertRows(row(1), row(2), row(3), row(4))
    const { bus, published } = memoryEventBus()
    const relay = createRelay({ database, bus: rejecting(new Set([uuid(3)]), bus) })

    expect(await relay.runOnce()).toBe(2)

    expect(idsOf(published())).toEqual([uuid(1), uuid(2)])
    expect(await sentIds()).toEqual([uuid(1), uuid(2)])
    expect(await unsentIds()).toEqual([uuid(3), uuid(4)])
  })

  it("publishes the unsent rows on the next run once the bus recovers, in order", async () => {
    await insertRows(row(1), row(2), row(3))
    const { bus, published, failNext } = memoryEventBus()
    const relay = createRelay({ database, bus })
    failNext(1)

    expect(await relay.runOnce()).toBe(0)
    expect(published()).toEqual([])
    expect(await unsentIds()).toEqual([uuid(1), uuid(2), uuid(3)])

    expect(await relay.runOnce()).toBe(3)
    expect(idsOf(published())).toEqual([uuid(1), uuid(2), uuid(3)])
    expect(await unsentIds()).toEqual([])
  })

  it("publishes again after a crash between the publish and the commit: at-least-once", async () => {
    await insertRows(row(1), row(2))
    const { bus, published } = memoryEventBus()
    const crashBeforeCommit: typeof database = {
      ...database,
      transaction: (work) =>
        database.transaction(async (tx) => {
          await work(tx)
          throw new Error("crash before commit")
        }),
    }

    await expect(createRelay({ database: crashBeforeCommit, bus }).runOnce()).rejects.toThrow("crash before commit")
    expect(await unsentIds()).toEqual([uuid(1), uuid(2)])

    await createRelay({ database, bus }).runOnce()

    expect(idsOf(published())).toEqual([uuid(1), uuid(2), uuid(1), uuid(2)])
    expect(await unsentIds()).toEqual([])
  })

  it("never publishes a row twice when two relays run at once", async () => {
    const rows = Array.from({ length: 20 }, (_, index) => row(index + 1))
    await insertRows(...rows)
    const { bus, published } = memoryEventBus()
    const slow: EventBus = { publish: async (event) => (await sleep(10), bus.publish(event)) }
    const drain = async () => {
      const relay = createRelay({ database, bus: slow, batchSize: 5 })
      const counts: number[] = []
      do counts.push(await relay.runOnce())
      while (counts[counts.length - 1]! > 0)
      return counts
    }

    const [first, second] = await Promise.all([drain(), drain()])

    expect(idsOf(published()).sort()).toEqual(rows.map(({ id }) => id))
    expect(first[0]).toBe(5)
    expect(second[0]).toBe(5)
    expect(await unsentIds()).toEqual([])
  })
})

describe("relay.start", () => {
  const sixtySeconds = 60_000

  it("publishes the rows present at the start, then wakes on NOTIFY long before the poll interval", async () => {
    await insertRows(row(1))
    const { bus, published } = memoryEventBus()
    const relay = createRelay({ database, bus, pollIntervalMillis: sixtySeconds })
    const running = relay.start()
    try {
      await eventually(() => published().length === 1)

      await insertRows(row(2))
      await eventually(() => published().length === 2, 3000)

      expect(idsOf(published())).toEqual([uuid(1), uuid(2)])
      expect(await unsentIds()).toEqual([])
    } finally {
      await relay.stop()
    }
    await running
  })

  it("retries a rejected publish at the next poll when nothing notifies", async () => {
    await insertRows(row(1))
    const { bus, published, failNext } = memoryEventBus()
    failNext(1)
    const relay = createRelay({ database, bus, pollIntervalMillis: 100 })
    const running = relay.start()
    try {
      await eventually(() => published().length === 1)
      expect(idsOf(published())).toEqual([uuid(1)])
    } finally {
      await relay.stop()
    }
    await running
  })

  it("stop returns promptly while the relay waits, and start resolves", async () => {
    await insertRows(row(1))
    const { bus, published } = memoryEventBus()
    const relay = createRelay({ database, bus, pollIntervalMillis: sixtySeconds })
    const running = relay.start()
    await eventually(() => published().length === 1)

    const stoppingAt = Date.now()
    await relay.stop()
    await running

    expect(Date.now() - stoppingAt).toBeLessThan(3000)
  })

  it("resolves at once when stopped before it starts", async () => {
    const relay = createRelay({ database, bus: memoryEventBus().bus })

    await relay.stop()

    await relay.start()
  })
})
