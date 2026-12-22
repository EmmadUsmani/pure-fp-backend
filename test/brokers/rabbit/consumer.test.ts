import { describe, expect, it } from "vitest"
import { depth, eventually, exists, flakyLoad, harness, orderOf, paidOrder, pendingOrder, shippedEvents, useBrokers, versionOf, admin } from "./support.ts"

useBrokers()

const shippedStatus = async (orderId: Parameters<typeof orderOf>[0]) => {
  const order = await orderOf(orderId)
  return order.status === "shipped" ? order : undefined
}

describe("the RabbitMQ consumer", () => {
  it("marks a paid order shipped when the warehouse dispatches it, and acknowledges the message", async () => {
    const { warehouse, consumer, topology } = await harness("ship")
    const orderId = await paidOrder()
    await consumer().start()

    await warehouse.dispatch(orderId)

    const order = await eventually(() => shippedStatus(orderId), "the order to be shipped")
    expect(order).toMatchObject({ status: "shipped", shipmentId: `shipment-${orderId}` })
    await eventually(async () => ((await depth(topology.queue)) === 0 ? true : undefined), "the queue to drain")
    expect(await depth(topology.deadQueue)).toBe(0)
  })

  it("ships once when the same message is delivered twice", async () => {
    const { warehouse, consumer, outcomes, errors } = await harness("duplicate")
    const orderId = await paidOrder()
    await consumer().start()

    await warehouse.dispatch(orderId)
    await warehouse.dispatch(orderId)

    await eventually(async () => (outcomes.length === 2 ? true : undefined), "both deliveries to be handled")
    expect(outcomes).toEqual(["done", "done"])
    expect(await shippedEvents(orderId)).toHaveLength(1)
    expect(await versionOf(orderId)).toBe(4)
    expect(errors).toEqual([])
  })

  it("acknowledges a dispatch for an order that cannot ship: a domain error is handled, not retried", async () => {
    const { warehouse, consumer, outcomes, topology } = await harness("invalid")
    const orderId = await pendingOrder()
    await consumer().start()

    await warehouse.dispatch(orderId)

    await eventually(async () => (outcomes.length === 1 ? true : undefined), "the delivery to be handled")
    expect(outcomes).toEqual(["done"])
    expect((await orderOf(orderId)).status).toBe("pending")
    await eventually(async () => ((await depth(topology.queue)) === 0 ? true : undefined), "the queue to drain")
    expect(await depth(topology.deadQueue)).toBe(0)
  })

  it("dead-letters malformed messages and carries on with the next one", async () => {
    const { warehouse, consumer, outcomes, topology } = await harness("malformed")
    const orderId = await paidOrder()
    const publisher = admin.createPublisher({ confirm: true })
    await consumer().start()

    await publisher.send({ exchange: topology.exchange, routingKey: "shipment.dispatched", messageId: "not-json" }, "{this is not json")
    await publisher.send({ exchange: topology.exchange, routingKey: "shipment.dispatched", messageId: "no-ids" }, { orderId: "", shipmentId: "s-1" })
    await warehouse.dispatch(orderId)
    await publisher.close()

    const order = await eventually(() => shippedStatus(orderId), "the order to be shipped")
    expect(order.status).toBe("shipped")
    const dead = await eventually(async () => ((await depth(topology.deadQueue)) === 2 ? true : undefined), "both bad messages to be dead-lettered")
    expect(dead).toBe(true)
    expect(outcomes).toEqual(["dead", "done"])
    expect(await depth(topology.queue)).toBe(0)
    const reasons = [await admin.basicGet({ queue: topology.deadQueue, noAck: true }), await admin.basicGet({ queue: topology.deadQueue, noAck: true })]
    expect(reasons.map((message) => message?.messageId).sort()).toEqual(["no-ids", "not-json"])
    expect(reasons[0]?.headers?.["x-first-death-reason"]).toBe("rejected")
  })

  it("retries a message whose handler fails twice, then acknowledges it", async () => {
    const { warehouse, consumer, outcomes, topology } = await harness("flaky")
    const orderId = await paidOrder()
    const flaky = flakyLoad(2)
    await consumer({ handlers: flaky.handlers }).start()

    await warehouse.dispatch(orderId)

    await eventually(() => shippedStatus(orderId), "the order to be shipped")
    expect(outcomes).toEqual(["retry", "retry", "done"])
    expect(flaky.calls()).toBe(3)
    await eventually(async () => ((await depth(topology.queue)) === 0 ? true : undefined), "the queue to drain")
    expect(await depth(topology.deadQueue)).toBe(0)
  })

  it("dead-letters a message that keeps failing once its attempts are used up", async () => {
    const { warehouse, consumer, outcomes, errors, topology } = await harness("exhausted")
    const orderId = await paidOrder()
    const broken = flakyLoad(Number.POSITIVE_INFINITY)
    await consumer({ handlers: broken.handlers, maxAttempts: 3 }).start()

    await warehouse.dispatch(orderId)

    await eventually(async () => ((await depth(topology.deadQueue)) === 1 ? true : undefined), "the message to be dead-lettered")
    expect(outcomes).toEqual(["retry", "retry", "retry"])
    expect(broken.calls()).toBe(3)
    expect(errors).toHaveLength(1)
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
})
