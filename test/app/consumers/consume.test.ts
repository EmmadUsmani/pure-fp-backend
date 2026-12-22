import { Schema } from "effect"
import { describe, expect, it } from "vitest"
import { checkoutHandlers } from "../../../adapters/runtime/index.ts"
import { handleMessage, messageWorkflowId } from "../../../app/consumers/index.ts"
import { memoryBackend } from "../../../app/roles/index.ts"
import { combineHandlers } from "../../../app/runtime/index.ts"
import { ok } from "../../../core/result.ts"
import { placeOrder } from "../../../core/orders/index.ts"
import { call, defineWorkflow, NewId } from "../../../core/workflow/index.ts"
import { OrderLineSchema } from "../../../http/schemas.ts"

const Cart = Schema.Struct({ cartId: Schema.String, lines: Schema.Array(OrderLineSchema) })
const schema = Schema.toStandardSchemaV1(Cart)

const cart = { cartId: "cart-1", lines: [{ sku: "sku-a", quantity: 2, unitPriceCents: 500 }] }

const setup = () => {
  const backend = memoryBackend()
  const runtime = { handlers: combineHandlers(backend.handlers, checkoutHandlers(backend.workflowStore)) }
  const logged: string[] = []
  const handle = (messageId: string, payload: unknown, extra: { readonly attempt?: number; readonly maxAttempts?: number } = {}) =>
    handleMessage({ messageId, payload, schema, workflow: placeOrder, toInput: ({ lines }) => ({ lines }), runtime, log: (line) => logged.push(line), ...extra })
  return { backend, runtime, logged, handle }
}

describe("handleMessage", () => {
  it("runs the workflow for a valid message and reports it done", async () => {
    const { backend, handle } = setup()
    expect(await handle("m1", cart)).toBe("done")
    expect([...backend.orders.snapshot().values()].map(({ order }) => order.status)).toEqual(["pending"])
  })

  it("sets an invalid message aside without running anything", async () => {
    const { backend, handle, logged } = setup()
    expect(await handle("m1", { cartId: "cart-1", lines: [{ sku: "", quantity: -1, unitPriceCents: 1 }] })).toBe("dead")
    expect(await handle("m2", "not an object")).toBe("dead")
    expect(await handle("m3", undefined)).toBe("dead")
    expect(backend.orders.snapshot().size).toBe(0)
    expect(logged).toHaveLength(3)
  })

  it("sets aside a message whose input cannot be built", async () => {
    const { runtime } = setup()
    const outcome = await handleMessage({
      messageId: "m1",
      payload: cart,
      schema,
      workflow: placeOrder,
      toInput: () => {
        throw new Error("cannot map")
      },
      runtime,
      log: () => undefined,
    })
    expect(outcome).toBe("dead")
  })

  it("a redelivery of the same message id creates one order; another id creates another", async () => {
    const { backend, handle } = setup()
    expect(await handle("m1", cart)).toBe("done")
    expect(await handle("m1", cart)).toBe("done")
    expect(await handle("m1", cart)).toBe("done")
    expect(backend.orders.snapshot().size).toBe(1)

    expect(await handle("m2", cart)).toBe("done")
    expect(backend.orders.snapshot().size).toBe(2)
  })

  it("derives the workflow id from the message id", async () => {
    const { runtime } = setup()
    const generate = defineWorkflow({ name: "test.generate" }, function* () {
      const id = yield* call(NewId.make())
      return id
    })
    const ids: string[] = []
    const record = defineWorkflow({ name: "test.record" }, function* () {
      const generated = yield* generate.body(undefined)
      if (generated.ok) ids.push(generated.value)
      return ok(undefined)
    })
    const run = (messageId: string) => handleMessage({ messageId, payload: cart, schema, workflow: record, toInput: () => undefined, runtime, log: () => undefined })

    await run("m1")
    await run("m1")
    await run("m2")

    expect(ids[0]).toBe(ids[1])
    expect(ids[2]).not.toBe(ids[0])
    expect(messageWorkflowId("m1")).toBe("msg:m1")
  })

  it("a crashed workflow is retried until the attempts run out, then set aside", async () => {
    const { runtime, logged } = setup()
    const crashing = defineWorkflow({ name: "test.crash" }, function* () {
      yield* call(NewId.make())
      throw new Error("boom")
      return ok(undefined)
    })
    const run = (attempt: number) =>
      handleMessage({ messageId: "m1", payload: cart, schema, workflow: crashing, toInput: () => undefined, runtime, attempt, maxAttempts: 3, log: (line) => logged.push(line) })

    expect(await run(1)).toBe("retry")
    expect(await run(2)).toBe("retry")
    expect(await run(3)).toBe("dead")
    expect(logged.at(-1)).toContain("giving up")
  })

  it("an Unavailable result is retried like a crash", async () => {
    const { handle } = setup()
    // No handlers for the order store: every step is Unavailable.
    const outcome = (attempt: number) =>
      handleMessage({
        messageId: "m1",
        payload: cart,
        schema,
        workflow: placeOrder,
        toInput: ({ lines }) => ({ lines }),
        runtime: { handlers: {} },
        attempt,
        maxAttempts: 2,
        log: () => undefined,
      })
    expect(await outcome(1)).toBe("retry")
    expect(await outcome(2)).toBe("dead")
    expect(await handle("m1", cart)).toBe("done")
  })

  it("a domain error is done: the message was processed", async () => {
    const { backend, handle, logged } = setup()
    expect(await handle("m1", { cartId: "cart-1", lines: [] })).toBe("done")
    expect(backend.orders.snapshot().size).toBe(0)
    expect(logged[0]).toContain("EmptyOrder")
  })
})
