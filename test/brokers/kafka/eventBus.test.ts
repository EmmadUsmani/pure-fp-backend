import { describe, expect, it } from "vitest"
import { eventsTopic, kafkaEventBus } from "@pure-fp-backend/framework/adapters/kafka"
import { outbox } from "@pure-fp-backend/framework/adapters/pg"
import { query } from "@pure-fp-backend/framework/db"
import { createRelay, type OutboxEvent } from "@pure-fp-backend/framework/relay"
import { pgBackend } from "../../../app/roles/index.ts"
import { useDatabase } from "../../pg/support.ts"
import { brokers, readTopic, runId, trackTopic, useCleanup } from "./support.ts"

useCleanup()
const database = useDatabase()

const aggregatetype = `${runId}order`
const topic = trackTopic(eventsTopic(aggregatetype))

const event = (n: number, aggregateid: string): OutboxEvent => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  aggregatetype,
  aggregateid,
  type: "OrderPlaced",
  payload: { n },
})

describe("the Kafka event bus", () => {
  it("publishes to <aggregatetype>.events, keyed by aggregate, the event as JSON and its id in a header", async () => {
    const bus = kafkaEventBus({ brokers, clientId: `${runId}-bus` })
    const events = [event(1, "o-1"), event(2, "o-2"), event(3, "o-1"), event(4, "o-1")]
    for (const published of events) await bus.publish(published)
    await bus.close()

    const records = await readTopic(topic, events.length)

    expect(records).toHaveLength(4)
    for (const record of records) {
      const published = JSON.parse(record.value) as OutboxEvent
      expect(record.topic).toBe(topic)
      expect(record.key).toBe(published.aggregateid)
      expect(record.headers.get("event-id")).toBe(published.id)
      expect(published).toEqual(events.find(({ id }) => id === published.id))
    }
    // One aggregate's events share a partition, in publish order.
    const ofO1 = records.filter(({ key }) => key === "o-1").toSorted((a, b) => Number(a.offset - b.offset))
    expect(new Set(ofO1.map(({ partition }) => partition)).size).toBe(1)
    expect(ofO1.map(({ value }) => (JSON.parse(value) as OutboxEvent).id)).toEqual([event(1, "o-1").id, event(3, "o-1").id, event(4, "o-1").id])
  })

  it("rejects when the broker cannot be reached, so the relay retries", async () => {
    const bus = kafkaEventBus({ brokers: ["127.0.0.1:1"], clientId: `${runId}-unreachable` })
    await expect(bus.publish(event(9, "o-9"))).rejects.toThrow()
    await bus.close().catch(() => undefined)
  }, 60_000)
})

describe("the relay with the Kafka bus", () => {
  it("publishes outbox rows to Kafka and marks them sent", async () => {
    const rows = [1, 2, 3].map((n) => ({ ...event(100 + n, "o-relay"), createdAt: new Date(n * 1000) }))
    await database.transaction((tx) => tx.execute(query.insert(outbox).values(rows)))
    const backend = pgBackend({ databaseUrl: process.env.DATABASE_URL ?? "postgres://pfb:pfb@127.0.0.1:55432/pfb", kafkaBrokers: brokers })
    try {
      const { outbox: source } = backend
      if (source === undefined) throw new Error("the Postgres backend has an outbox")
      expect(await createRelay({ database: source.database, bus: source.bus, url: source.url }).runOnce()).toBe(3)
    } finally {
      await backend.close()
    }

    const records = await readTopic(topic, 7)
    const relayed = records.filter(({ key }) => key === "o-relay")
    expect(relayed.map(({ value }) => (JSON.parse(value) as OutboxEvent).id)).toEqual(rows.map(({ id }) => id))
    expect(relayed.map(({ headers }) => headers.get("event-id"))).toEqual(rows.map(({ id }) => id))
    const unsent = await database.transaction((tx) => tx.rows(query.select({ id: outbox.id, sentAt: outbox.sentAt }).from(outbox)))
    expect(unsent.every(({ sentAt }) => sentAt !== null)).toBe(true)
  })
})
