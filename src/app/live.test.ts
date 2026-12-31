import { afterEach, describe, expect, it } from "vitest"
import { SaveOrder } from "../modules/orders/index.pure.ts"
import { invoke } from "../shared/invoke.fixtures.ts"
import { shipped } from "../modules/orders/orders.fixtures.ts"
import { connect, eventually, gate, liveApp, quietFor, type Client } from "./liveApp.fixtures.ts"

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()))
})

const start = async (...args: Parameters<typeof liveApp>) => {
  const app = await liveApp(...args)
  cleanups.push(app.stop)
  return app
}

const open = async (url: string): Promise<Client> => {
  const client = await connect(url)
  cleanups.push(() => client.close())
  return client
}

describe("the live order socket", () => {
  it("sends the snapshot of a subscribed order, then its changes as they happen", async () => {
    const { url, placeOrder, request } = await start()
    const id = await placeOrder()
    const client = await open(url)

    client.send({ type: "subscribe", orderId: id })
    expect(await client.next()).toMatchObject({ type: "snapshot", orderId: id, version: 1, order: { id, status: "pending" } })

    await request("POST", `/orders/${id}/cancel`, { reason: "customer" })
    expect(await client.next()).toEqual({
      type: "event",
      orderId: id,
      version: 2,
      event: { type: "OrderCancelled", reason: "customer" },
    })
  })

  it("cancels the order for an inbound cancel, with the same outcome as the HTTP route", async () => {
    const { url, placeOrder, request } = await start()
    const viaSocket = await placeOrder()
    const viaHttp = await placeOrder()
    const client = await open(url)

    client.send({ type: "subscribe", orderId: viaSocket })
    await client.next()
    client.send({ type: "cancel", orderId: viaSocket, reason: "outOfStock" })
    expect(await client.next()).toMatchObject({ type: "event", orderId: viaSocket, version: 2, event: { type: "OrderCancelled", reason: "outOfStock" } })

    await request("POST", `/orders/${viaHttp}/cancel`, { reason: "outOfStock" })
    const [socketOrder, httpOrder] = await Promise.all(
      [viaSocket, viaHttp].map(async (id) => (await request("GET", `/orders/${id}`)).json() as Promise<Record<string, unknown>>),
    )
    expect({ ...socketOrder, id: undefined }).toEqual({ ...httpOrder, id: undefined })
    expect(socketOrder).toMatchObject({ status: "cancelled", reason: "outOfStock" })
  })

  it("answers a cancel the domain refuses, or one for an unknown order, with an error, and keeps the connection", async () => {
    const { url, orders, placeOrder } = await start()
    await invoke(orders.handlers, SaveOrder, { order: shipped, expectedVersion: 0, events: [] })
    const client = await open(url)

    client.send({ type: "cancel", orderId: shipped.id, reason: "customer" })
    expect(await client.next()).toMatchObject({ type: "error", code: "InvalidTransition", orderId: shipped.id })
    client.send({ type: "cancel", orderId: "nobody", reason: "customer" })
    expect(await client.next()).toMatchObject({ type: "error", code: "OrderNotFound", orderId: "nobody" })

    const id = await placeOrder()
    client.send({ type: "subscribe", orderId: id })
    expect(await client.next()).toMatchObject({ type: "snapshot", orderId: id })
  })

  it("tells the client when the snapshot cannot be read at all", async () => {
    const { url, placeOrder, hub } = await start({
      wrapLoad: () => () => Promise.reject(new Error("the store is down")),
    })
    const id = await placeOrder()
    const client = await open(url)

    client.send({ type: "subscribe", orderId: id })
    expect(await client.next()).toMatchObject({ type: "error", code: "Unavailable", orderId: id })
    await eventually(async () => (await hub.topics()).length === 0)
  })

  it("tells the client about a frame it cannot read, and about an order that does not exist", async () => {
    const { url, hub } = await start()
    const client = await open(url)

    client.send({ type: "shout", orderId: "o" })
    expect(await client.next()).toMatchObject({ type: "error", code: "InvalidMessage" })

    client.send({ type: "subscribe", orderId: "nobody" })
    expect(await client.next()).toMatchObject({ type: "error", code: "OrderNotFound", orderId: "nobody" })
    await eventually(async () => (await hub.topics()).length === 0)
  })

  it("gives every socket on the same order every event", async () => {
    const { url, placeOrder, request } = await start()
    const id = await placeOrder()
    const [first, second] = [await open(url), await open(url)]

    for (const client of [first, second]) {
      client.send({ type: "subscribe", orderId: id })
      expect(await client.next()).toMatchObject({ type: "snapshot", orderId: id, version: 1 })
    }
    await request("POST", `/orders/${id}/cancel`, { reason: "customer" })
    for (const client of [first, second]) {
      expect(await client.next()).toMatchObject({ type: "event", orderId: id, version: 2 })
    }
  })

  it("keeps the topic while any socket is on it and drops it with the last", async () => {
    const { url, placeOrder, hub } = await start()
    const id = await placeOrder()
    const [first, second] = [await open(url), await open(url)]
    for (const client of [first, second]) {
      client.send({ type: "subscribe", orderId: id })
      await client.next()
    }
    expect(await hub.topics()).toEqual([id])

    await first.close()
    await quietFor(50)
    expect(await hub.topics()).toEqual([id])

    await second.close()
    await eventually(async () => (await hub.topics()).length === 0)
  })

  it("stops sending an order's events after an unsubscribe, and leaves its topic", async () => {
    const { url, placeOrder, request, hub } = await start()
    const id = await placeOrder()
    const client = await open(url)
    client.send({ type: "subscribe", orderId: id })
    await client.next()

    client.send({ type: "unsubscribe", orderId: id })
    await eventually(async () => (await hub.topics()).length === 0)
    await request("POST", `/orders/${id}/cancel`, { reason: "customer" })
    await quietFor(100)
    expect(client.unread()).toEqual([])
  })

  it("follows several orders on one socket", async () => {
    const { url, placeOrder, request } = await start()
    const [one, two] = [await placeOrder(), await placeOrder()]
    const client = await open(url)
    for (const id of [one, two]) {
      client.send({ type: "subscribe", orderId: id })
      expect(await client.next()).toMatchObject({ type: "snapshot", orderId: id })
    }
    await request("POST", `/orders/${two}/cancel`, { reason: "customer" })
    expect(await client.next()).toMatchObject({ type: "event", orderId: two, version: 2 })
  })

  it("answers a plain HTTP request to the socket path with 426, and still routes /orders/:id", async () => {
    const { request, placeOrder } = await start()
    const response = await request("GET", "/orders/live")
    expect(response.status).toBe(426)
    expect(await response.json()).toEqual({ error: "UpgradeRequired" })
    expect((await request("GET", `/orders/${await placeOrder()}`)).status).toBe(200)
  })
})

describe("the snapshot race, through the real shell", () => {
  it("delivers a change made while the snapshot is in flight: the snapshot is read at version 1, the change is version 2", async () => {
    const delivery = gate()
    const { url, placeOrder, request, hub } = await start({
      wrapLoad: (load) => async (orderId) => {
        const read = await load(orderId)
        await delivery.opened
        return read
      },
    })
    const id = await placeOrder()
    const client = await open(url)
    client.send({ type: "subscribe", orderId: id })
    await eventually(async () => (await hub.topics()).length === 1)

    await request("POST", `/orders/${id}/cancel`, { reason: "customer" })
    await quietFor(50)
    delivery.open()

    expect(await client.next()).toMatchObject({ type: "snapshot", version: 1, order: { status: "pending" } })
    expect(await client.next()).toMatchObject({ type: "event", version: 2, event: { type: "OrderCancelled" } })
    await quietFor(100)
    expect(client.unread()).toEqual([])
  })

  it("drops an event that the snapshot already contains: it is read at version 2 and the event is version 2", async () => {
    const reading = gate()
    const { url, placeOrder, request, hub } = await start({
      wrapLoad: (load) => async (orderId) => {
        await reading.opened
        return load(orderId)
      },
    })
    const id = await placeOrder()
    const client = await open(url)
    client.send({ type: "subscribe", orderId: id })
    await eventually(async () => (await hub.topics()).length === 1)

    await request("POST", `/orders/${id}/cancel`, { reason: "customer" })
    await quietFor(50)
    reading.open()

    expect(await client.next()).toMatchObject({ type: "snapshot", version: 2, order: { status: "cancelled" } })
    await quietFor(100)
    expect(client.unread()).toEqual([])
  })

  it("ignores a snapshot that a closed subscription was still loading when the client subscribed again", async () => {
    const reads: { release: () => void }[] = []
    const { url, placeOrder, request, hub } = await start({
      wrapLoad: (load) => async (orderId) => {
        const read = await load(orderId)
        const held = gate()
        reads.push({ release: held.open })
        await held.opened
        return read
      },
    })
    const id = await placeOrder()
    const client = await open(url)

    client.send({ type: "subscribe", orderId: id })
    await eventually(async () => reads.length === 1)
    client.send({ type: "unsubscribe", orderId: id })
    await eventually(async () => (await hub.topics()).length === 0)
    await request("POST", `/orders/${id}/cancel`, { reason: "customer" })
    client.send({ type: "subscribe", orderId: id })
    await eventually(async () => reads.length === 2)

    reads[0]?.release()
    await quietFor(50)
    expect(client.unread()).toEqual([])
    reads[1]?.release()
    expect(await client.next()).toMatchObject({ type: "snapshot", version: 2 })
  })
})
