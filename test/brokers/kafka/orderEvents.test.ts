import { Admin } from "@platformatic/kafka"
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest"
import { decodeOrderEvent, kafkaOrderEvents } from "../../../adapters/kafka/index.ts"
import { eventsTopic, kafkaEventBus } from "@pure-fp-backend/framework/event-bus/kafka"
import { createApp } from "@pure-fp-backend/framework/http"
import { createLiveHub, liveOperations, liveRoute } from "../../../app/live/index.ts"
import { createRelay, type EventBus } from "@pure-fp-backend/framework/outbox"
import { appHandlers, createDurableWorker, parseConfig, pgBackend, startApp } from "../../../app/roles/index.ts"
import { seedStock } from "../../../app/roles/seedStock.ts"
import { routes } from "../../../http/index.ts"
import { client as httpClient, seedFor, waitFor } from "../../app/roles/support.ts"
import { connect, quietFor, type Client } from "../../app/live/fixtures.ts"
import { databaseUrl, useAppDatabase } from "../../pg/app/support.ts"
import { brokers, groupName, runId, trackTopic, useCleanup } from "./support.ts"

useCleanup()
useAppDatabase()

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const open = async (url: string): Promise<Client> => {
  const socket = await connect(url)
  cleanups.push(() => socket.close())
  return socket
}

const subscribe = async (socket: Client, orderId: string): Promise<number> => {
  socket.send({ type: "subscribe", orderId })
  const snapshot = await socket.next()
  expect(snapshot).toMatchObject({ type: "snapshot", orderId })
  return snapshot["version"] as number
}

describe("decodeOrderEvent", () => {
  const row = (payload: unknown, aggregateid: unknown = "o-1") => JSON.stringify({ id: "e-1", aggregatetype: "order", aggregateid, type: "OrderCancelled", payload })

  it("reads the order from aggregateid, the version from the payload, and leaves the event without it", () => {
    expect(decodeOrderEvent(row({ type: "OrderCancelled", reason: "customer", aggregateVersion: 4 }))).toEqual({
      orderId: "o-1",
      event: { type: "OrderCancelled", reason: "customer" },
      version: 4,
    })
  })

  it.each([
    ["not JSON", "{"],
    ["not an object", "[]"],
    ["no payload", JSON.stringify({ aggregateid: "o-1" })],
    ["an empty order id", row({ type: "OrderPaid", chargeId: "c-1", aggregateVersion: 1 }, "")],
    ["an unknown event type", row({ type: "OrderRefunded", aggregateVersion: 2 })],
    ["no version", row({ type: "OrderPaid", chargeId: "c-1" })],
    ["a version that is not a positive whole number", row({ type: "OrderPaid", chargeId: "c-1", aggregateVersion: 0 })],
    ["a stock event", row({ type: "Restocked", quantity: 1, aggregateVersion: 1 })],
  ])("skips %s", (_name, text) => {
    expect(decodeOrderEvent(text)).toBeUndefined()
  })
})

/**
 * An order saved in Postgres reaches a subscribed socket through the relay, a Kafka topic and the Kafka source.
 * The topic is one of this run's own: the relay's bus publishes each row under an aggregate type whose topic it is.
 */
describe("the live hub fed by Kafka", () => {
  const aggregatetype = `${runId}order`
  const topic = trackTopic(eventsTopic(aggregatetype))

  const setup = async () => {
    const backend = pgBackend({ databaseUrl })
    cleanups.push(() => backend.close())
    const handlers = appHandlers(backend)
    await seedStock(handlers, seedFor("sku-a=5,sku-b=5"))
    const hub = await createLiveHub({
      events: kafkaOrderEvents({ brokers, topic, groupId: groupName("live"), clientId: `${runId}-live` }),
      ...liveOperations({ handlers }),
    })
    cleanups.push(() => hub.close())
    const server = await createApp(routes, { handlers, sockets: [liveRoute(hub)] }).listen(0)
    cleanups.push(() => server.close())
    const kafka = kafkaEventBus({ brokers, clientId: `${runId}-relay` })
    cleanups.push(() => kafka.close())
    // Only the order's events go to this run's topic; the stock events of the same outbox are not what this test reads.
    const bus: EventBus = { publish: (event) => (event.aggregatetype === "order" ? kafka.publish({ ...event, aggregatetype }) : Promise.resolve()) }
    if (backend.outbox === undefined) throw new Error("the Postgres backend has an outbox")
    const relay = createRelay({ database: backend.outbox.database, bus, url: databaseUrl })
    const web = httpClient({ fetch: (request) => fetch(new Request(`http://127.0.0.1:${server.port}${new URL(request.url).pathname}`, request)) })
    return { backend, relay, worker: createDurableWorker(backend), web, url: `ws://127.0.0.1:${server.port}/orders/live` }
  }

  it("sends the event of an order saved after the snapshot, at the version the save gave it, and none the snapshot holds", async () => {
    const { relay, worker, web, url } = await setup()
    const placed = await web.place()
    await worker.runOnce() // reserved: version 2
    const socket = await open(url)
    expect(await subscribe(socket, placed.id)).toBe(2)

    await web.authorize(placed.id)
    await worker.runOnce() // paid: version 3
    // The outbox holds the order's versions 1, 2 and 3; the socket already has the first two inside its snapshot.
    await relay.runOnce()

    expect(await nextMessage(socket)).toMatchObject({ type: "event", orderId: placed.id, version: 3, event: { type: "OrderPaid" } })
    await quietFor(300)
    expect(socket.unread()).toEqual([])
  })

  it("reports a cancel that the socket asked for, once the relay has published it", async () => {
    const { relay, web, url } = await setup()
    const placed = await web.place()
    const socket = await open(url)
    expect(await subscribe(socket, placed.id)).toBe(1)

    socket.send({ type: "cancel", orderId: placed.id, reason: "customer" })
    await waitFor(async () => ((await web.order(placed.id)).status === "cancelled" ? true : undefined))
    await relay.runOnce()

    expect(await nextMessage(socket)).toMatchObject({ type: "event", orderId: placed.id, version: 2, event: { type: "OrderCancelled", reason: "customer" } })
  })
})

/**
 * The application's own wiring: `--role=web` reads `order.events` when `KAFKA_BROKERS` is set; `--role=relay` publishes
 * the outbox to it. The topics and the web role's `live-<random>` groups are the application's own, not this run's:
 * afterwards the test removes the ones it found missing, and leaves what was already on the broker.
 */
describe("the web role on Postgres with Kafka", () => {
  const applicationTopics = [eventsTopic("order"), eventsTopic("stock")]
  let topicsBefore: readonly string[] = []
  let groupsBefore: readonly string[] = []

  beforeAll(async () => {
    const admin = new Admin({ clientId: `${runId}-probe`, bootstrapBrokers: [...brokers] })
    topicsBefore = await admin.listTopics()
    groupsBefore = [...(await admin.listGroups()).keys()]
    await admin.close()
  })
  afterAll(async () => {
    const admin = new Admin({ clientId: `${runId}-cleanup-live`, bootstrapBrokers: [...brokers] })
    const groups = [...(await admin.listGroups()).keys()].filter((group) => group.startsWith("live-") && !groupsBefore.includes(group))
    for (const group of groups) await admin.deleteGroups({ groups: [group] }).catch(() => undefined)
    const created = applicationTopics.filter((topic) => !topicsBefore.includes(topic))
    if (created.length > 0) await admin.deleteTopics({ topics: created }).catch(() => undefined)
    await admin.close()
  })

  const run = async (role: string) => {
    const config = parseConfig([`--role=${role}`], {
      DATABASE_URL: databaseUrl,
      KAFKA_BROKERS: brokers.join(","),
      PORT: "0",
      PFB_SEED_STOCK: "sku-a=5,sku-b=5",
    })
    if (!config.ok) throw new Error(config.error)
    const app = await startApp(config.value)
    cleanups.push(() => app.stop())
    return app
  }

  it("streams an order from placed to paid, with the web, worker and relay roles started apart", async () => {
    const web = await run("web")
    await run("worker")
    await run("relay")
    const { place, authorize } = httpClient({ fetch: (request) => fetch(new Request(`http://127.0.0.1:${web.webPort}${new URL(request.url).pathname}`, request)) })
    const placed = await place()
    const socket = await open(`ws://127.0.0.1:${web.webPort}/orders/live`)
    const snapshotVersion = await subscribe(socket, placed.id)

    await authorize(placed.id)

    const expected = [
      { type: "OrderReserved", version: 2 },
      { type: "OrderPaid", version: 3 },
    ].filter(({ version }) => version > snapshotVersion)
    for (const { type, version } of expected) {
      expect(await nextMessage(socket)).toMatchObject({ type: "event", orderId: placed.id, version, event: { type } })
    }
  })
})

/** The next message, waited for up to five seconds: the relay and Kafka add latency that the shared fixture's two seconds do not cover. */
const nextMessage = async (socket: Client): Promise<Record<string, unknown>> => {
  await waitFor(async () => (socket.unread().length > 0 ? true : undefined))
  return socket.next()
}
