import { describe, expect, it } from "vitest"
import { startWhenPossible } from "@pure-fp-backend/framework/consumers/rabbit"
import { openWarehouse } from "../../../simulators/warehouse.ts"
import {
  admin,
  depth,
  eventually,
  exists,
  flakyLoad,
  harness,
  newOrderId,
  onCleanup,
  orderOf,
  paidOrder,
  pendingOrder,
  shippedEvents,
  tallies,
  tally,
  tallyHandlers,
  url,
  useBrokers,
  versionOf,
} from "./warehouse.fixtures.ts"

useBrokers()

const shippedStatus = async (orderId: Parameters<typeof orderOf>[0]) => {
  const order = await orderOf(orderId)
  return order.status === "shipped" ? order : undefined
}

const drained = (queue: string) => eventually(async () => ((await depth(queue)) === 0 ? true : undefined), `${queue} to drain`)

describe("the RabbitMQ consumer", () => {
  it("marks a paid order shipped when the warehouse dispatches it, and acknowledges the message", async () => {
    const { warehouse, consumer, topology } = await harness("ship")
    const orderId = await paidOrder()
    await consumer().start()

    await warehouse.dispatch(orderId)

    const order = await eventually(() => shippedStatus(orderId), "the order to be shipped")
    expect(order).toMatchObject({ status: "shipped", shipmentId: `shipment-${orderId}` })
    await drained(topology.queue)
    expect(await depth(topology.deadQueue)).toBe(0)
  })

  it("ships once when the same message is delivered twice", async () => {
    const { warehouse, consumer, topology } = await harness("duplicate")
    const orderId = await paidOrder()
    const running = consumer()
    await running.start()

    await warehouse.dispatch(orderId)
    await warehouse.dispatch(orderId)
    await eventually(() => shippedStatus(orderId), "the order to be shipped")
    await drained(topology.queue)
    await running.stop()

    expect(await shippedEvents(orderId)).toHaveLength(1)
    expect(await versionOf(orderId)).toBe(4)
    expect(await depth(topology.deadQueue)).toBe(0)
  })

  it("does the effect of a message once however often it is delivered: the message id is the inbox key", async () => {
    const { warehouse, consumer, topology } = await harness("inbox")
    const orderId = newOrderId()
    const running = consumer({ workflow: tally, handlers: tallyHandlers })
    await running.start()

    await warehouse.dispatch(orderId, { messageId: `${orderId}-a` })
    await warehouse.dispatch(orderId, { messageId: `${orderId}-a` })
    await warehouse.dispatch(orderId, { messageId: `${orderId}-a` })
    await warehouse.dispatch(orderId, { messageId: `${orderId}-b` })
    await eventually(async () => ((await tallies(orderId)) === 2 ? true : undefined), "both messages to take effect")
    await drained(topology.queue)
    await running.stop()

    expect(await tallies(orderId)).toBe(2)
    expect(await depth(topology.queue)).toBe(0)
    expect(await depth(topology.deadQueue)).toBe(0)
  })

  it("acknowledges a dispatch for an order that cannot ship: a domain error is handled, not retried", async () => {
    const { warehouse, consumer, topology, logged } = await harness("invalid")
    const orderId = await pendingOrder()
    await consumer().start()

    await warehouse.dispatch(orderId)

    await eventually(async () => (logged.some((line) => line.includes("refused it")) ? true : undefined), "the refusal to be logged")
    await drained(topology.queue)
    expect((await orderOf(orderId)).status).toBe("pending")
    expect(await depth(topology.deadQueue)).toBe(0)
  })

  it("dead-letters malformed messages and carries on with the next one", async () => {
    const { warehouse, consumer, topology } = await harness("malformed")
    const orderId = await paidOrder()
    const publisher = admin.createPublisher({ confirm: true })
    await consumer().start()

    await publisher.send({ exchange: topology.exchange, routingKey: "shipment.dispatched", messageId: "not-json" }, "{this is not json")
    await publisher.send({ exchange: topology.exchange, routingKey: "shipment.dispatched", messageId: "no-ids" }, { orderId: "", shipmentId: "s-1" })
    await warehouse.dispatch(orderId)
    await publisher.close()

    await eventually(() => shippedStatus(orderId), "the order to be shipped")
    await eventually(async () => ((await depth(topology.deadQueue)) === 2 ? true : undefined), "both bad messages to be dead-lettered")
    expect(await depth(topology.queue)).toBe(0)
    const dead = [await admin.basicGet({ queue: topology.deadQueue, noAck: true }), await admin.basicGet({ queue: topology.deadQueue, noAck: true })]
    expect(dead.map((message) => message?.messageId).sort()).toEqual(["no-ids", "not-json"])
    expect(dead[0]?.headers?.["x-first-death-reason"]).toBe("rejected")
  })

  it("retries a message whose handler fails twice, then acknowledges it", async () => {
    const { warehouse, consumer, topology } = await harness("flaky")
    const orderId = await paidOrder()
    const flaky = flakyLoad(2)
    await consumer({ handlers: flaky.handlers }).start()

    await warehouse.dispatch(orderId)

    await eventually(() => shippedStatus(orderId), "the order to be shipped")
    expect(flaky.calls()).toBe(3)
    await drained(topology.queue)
    expect(await depth(topology.deadQueue)).toBe(0)
  })

  it("dead-letters a message that keeps failing once its attempts are used up", async () => {
    const { warehouse, consumer, topology, logged } = await harness("exhausted")
    const orderId = await paidOrder()
    const broken = flakyLoad(Number.POSITIVE_INFINITY)
    await consumer({ handlers: broken.handlers, maxAttempts: 3 }).start()

    await warehouse.dispatch(orderId)

    await eventually(async () => ((await depth(topology.deadQueue)) === 1 ? true : undefined), "the message to be dead-lettered")
    expect(broken.calls()).toBe(3)
    expect(logged.filter((line) => line.includes("giving up"))).toHaveLength(1)
    expect((await orderOf(orderId)).status).toBe("paid")
    expect(await depth(topology.queue)).toBe(0)
  })

  it("keeps our queue bound across a restart, so nothing published while we were down is lost", async () => {
    const { warehouse, consumer } = await harness("restart")
    const first = await paidOrder()
    const second = await paidOrder()
    const running = consumer()
    await running.start()
    await warehouse.dispatch(first)
    await eventually(() => shippedStatus(first), "the first order to be shipped")
    await running.stop()

    await warehouse.dispatch(second)
    expect((await orderOf(second)).status).toBe("paid")
    await consumer().start()

    await eventually(() => shippedStatus(second), "the second order to be shipped")
  })

  it("can be started again after it was stopped", async () => {
    const { warehouse, consumer } = await harness("again")
    const orderId = await paidOrder()
    const running = consumer()
    await running.start()
    await running.stop()
    await running.start()

    await warehouse.dispatch(orderId)

    await eventually(() => shippedStatus(orderId), "the order to be shipped")
  })

  it("does not create the producer's exchange: starting before the warehouse has declared it fails and creates nothing", async () => {
    const { topology, consumer } = await harness("ownership")
    const absent = `${topology.exchange}.absent`

    await expect(consumer({ exchange: absent }).start()).rejects.toThrow(/NOT_FOUND/)

    expect(await exists(absent)).toBe(false)
    expect(await exists(topology.deadLetterExchange)).toBe(false)
  })

  it("keeps trying to start until the warehouse has declared its exchange", async () => {
    const { topology, consumer, logged } = await harness("late")
    const late = `${topology.exchange}.late`
    const orderId = await paidOrder()
    const running = startWhenPossible(consumer({ exchange: late }), { retryBackoffMillis: 20, log: (line) => logged.push(line) })
    await running.start()
    await eventually(async () => (logged.some((line) => line.includes("could not start")) ? true : undefined), "a failed attempt")

    const warehouse = await openWarehouse({ url, exchange: late })
    onCleanup(() => warehouse.close())
    onCleanup(() => admin.exchangeDelete({ exchange: late }))
    await eventually(async () => {
      await warehouse.dispatch(orderId)
      return await shippedStatus(orderId)
    }, "the order to be shipped")
    await running.stop()
  })
})
