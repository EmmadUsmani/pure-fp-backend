import { describe, expect, it } from "vitest"
import { memoryEventBus } from "../../../src/event-bus/memory/index.ts"
import type { OutboxEvent } from "../../../src/outbox/index.ts"

const event = (id: string): OutboxEvent => ({
  id,
  aggregatetype: "order",
  aggregateid: "o1",
  type: "OrderPlaced",
  payload: { id },
})

describe("memoryEventBus", () => {
  it("records published events in order, repeats included", async () => {
    const { bus, published } = memoryEventBus()

    await bus.publish(event("a"))
    await bus.publish(event("b"))
    await bus.publish(event("a"))

    expect(published().map(({ id }) => id)).toEqual(["a", "b", "a"])
  })

  it("rejects the next n publishes without recording them, then recovers", async () => {
    const { bus, published, failNext } = memoryEventBus()
    failNext(2)

    await expect(bus.publish(event("a"))).rejects.toThrow()
    await expect(bus.publish(event("b"))).rejects.toThrow()
    await bus.publish(event("c"))

    expect(published().map(({ id }) => id)).toEqual(["c"])
  })

  it("returns a snapshot that later publishes do not change", async () => {
    const { bus, published } = memoryEventBus()
    await bus.publish(event("a"))
    const snapshot = published()

    await bus.publish(event("b"))

    expect(snapshot).toHaveLength(1)
  })
})
