import { inspectWorkflow } from "@pure-fp-backend/framework"
import { createBackend, memoryDriver } from "@pure-fp-backend/framework/module"
import { describe, expect, it } from "vitest"
import { workflows } from "./cli/registry.ts"
import { modules } from "./modules.ts"

const backend = createBackend({ modules, driver: memoryDriver() })

describe("the app's modules", () => {
  it("contribute the durable workflows, schedules, routes, tools and registered workflows", () => {
    expect(backend.durableWorkflows.map(({ name }) => name)).toEqual(["checkout", "maintenance.cleanupProcessedRequests"])
    expect(backend.schedules.map(({ name }) => name)).toEqual(["maintenance.cleanupProcessedRequests"])
    expect(backend.routes.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "GET /orders/:id",
      "POST /orders",
      "POST /orders/:id/cancel",
      "POST /payments/webhook",
    ])
    expect(backend.tools.map(({ name }) => name)).toEqual(["getOrder", "placeOrder", "cancelOrder"])
    expect(workflows.map(({ name }) => name).toSorted()).toEqual(backend.workflows.map(({ name }) => name).toSorted())
    expect(workflows).toContain(inspectWorkflow)
  })

  it("consume the same streams, under the same names", () => {
    expect(
      backend.consumers.map((consumer) =>
        consumer.kind === "kafka"
          ? { topic: consumer.topic, groupId: consumer.groupId, deadLetterTopic: consumer.deadLetterTopic }
          : { exchange: consumer.exchange, queue: consumer.queue, routingKey: consumer.routingKey, deadLetterExchange: consumer.deadLetterExchange },
      ),
    ).toEqual([
      { exchange: "warehouse.events", queue: "orders.shipments", routingKey: "shipment.dispatched", deadLetterExchange: undefined },
      { topic: "cart.checked_out", groupId: "orders", deadLetterTopic: undefined },
    ])
  })
})
