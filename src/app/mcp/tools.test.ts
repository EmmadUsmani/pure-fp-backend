import { afterEach, describe, expect, it, vi } from "vitest"
import { connect, lines, type CalledTool } from "./mcp.fixtures.ts"

type Connected = Awaited<ReturnType<typeof connect>>
const open: Connected[] = []
const start = async (options?: Parameters<typeof connect>[0]) => {
  const connected = await connect(options)
  open.push(connected)
  return connected
}
const call = async ({ client }: Connected, name: string, args: Record<string, unknown>) =>
  (await client.callTool({ name, arguments: args })) as CalledTool

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(open.splice(0).map(({ close }) => close()))
})

describe("tool listing", () => {
  it("lists the four tools with their input schemas and whether they write", async () => {
    const { client } = await start()
    const { tools } = await client.listTools()

    expect(tools.map(({ name }) => name)).toEqual(["getOrder", "placeOrder", "cancelOrder", "getWorkflowStatus"])
    const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]))

    expect(byName.getOrder?.inputSchema).toMatchObject({
      type: "object",
      properties: { orderId: { type: "string" } },
      required: ["orderId"],
    })
    expect(byName.getOrder?.annotations?.readOnlyHint).toBe(true)
    expect(byName.getWorkflowStatus?.annotations?.readOnlyHint).toBe(true)
    expect(byName.cancelOrder?.inputSchema).toMatchObject({
      properties: { reason: { enum: ["customer", "outOfStock", "paymentFailed", "paymentTimeout"] } },
      required: ["orderId", "reason"],
    })
    expect(byName.placeOrder?.inputSchema).toMatchObject({
      properties: { lines: { type: "array", items: { required: ["sku", "quantity", "unitPriceCents"] } } },
      required: ["lines"],
    })
  })

  it("offers an idempotencyKey on the tools that write and on no other", async () => {
    const { client } = await start()
    const { tools } = await client.listTools()
    const offering = tools.filter((tool) => "idempotencyKey" in (tool.inputSchema.properties ?? {})).map(({ name }) => name)
    expect(offering).toEqual(["placeOrder", "cancelOrder"])
    expect(tools.filter(({ annotations }) => annotations?.readOnlyHint === false).map(({ name }) => name)).toEqual(offering)
  })
})

describe("placing, reading and cancelling an order", () => {
  it("runs the order workflows and answers with text and structured JSON", async () => {
    const connected = await start()

    const placed = await call(connected, "placeOrder", { lines })
    expect(placed.isError).toBeUndefined()
    expect(placed.structuredContent).toMatchObject({ status: "pending", totalCents: 1250, lines })
    const orderId = placed.structuredContent?.id as string
    expect(JSON.parse(placed.content[0]?.text ?? "")).toEqual(placed.structuredContent)

    const fetched = await call(connected, "getOrder", { orderId })
    expect(fetched.structuredContent).toEqual(placed.structuredContent)

    const cancelled = await call(connected, "cancelOrder", { orderId, reason: "customer" })
    expect(cancelled.structuredContent).toMatchObject({ id: orderId, status: "cancelled", reason: "customer" })
    expect((await call(connected, "getOrder", { orderId })).structuredContent).toMatchObject({ status: "cancelled" })
  })

  it("reads the status of the checkout that placing an order started", async () => {
    const connected = await start()
    const placed = await call(connected, "placeOrder", { lines })

    const status = await call(connected, "getWorkflowStatus", { workflowId: `checkout:${placed.structuredContent?.id as string}` })

    expect(status.structuredContent).toMatchObject({ name: "checkout", status: "running", historyLength: 0 })
  })
})

describe("errors", () => {
  it("answers a domain error with isError and the error's tag", async () => {
    const connected = await start()
    const missing = await call(connected, "getOrder", { orderId: "no-such-order" })
    expect(missing.isError).toBe(true)
    expect(missing.structuredContent).toEqual({ error: "OrderNotFound" })

    const unknownWorkflow = await call(connected, "getWorkflowStatus", { workflowId: "nope" })
    expect(unknownWorkflow).toMatchObject({ isError: true, structuredContent: { error: "WorkflowNotFound" } })
  })

  it("answers an order the domain refuses with isError, and stores nothing", async () => {
    const connected = await start()
    const refused = await call(connected, "placeOrder", { lines: [] })
    expect(refused.isError).toBe(true)
    expect(refused.structuredContent).toHaveProperty("error")
    expect(connected.orders.snapshot().size).toBe(0)
  })

  it("answers an invalid input with isError and the issues, without running the workflow", async () => {
    const connected = await start()
    const invalid = await call(connected, "placeOrder", { lines: [{ sku: "sku-a", quantity: -1, unitPriceCents: 5 }] })
    expect(invalid.isError).toBe(true)
    expect(invalid.structuredContent).toMatchObject({ error: "InvalidInput" })
    expect(connected.orders.snapshot().size).toBe(0)
  })

  it("fails the protocol request for a tool that does not exist", async () => {
    const connected = await start()
    await expect(call(connected, "dropTables", {})).rejects.toThrow(/Unknown tool: dropTables/)
  })
})

describe("idempotency", () => {
  it("returns the same order for a retry with the same idempotencyKey, and stores one", async () => {
    const connected = await start()
    const first = await call(connected, "placeOrder", { lines, idempotencyKey: "cart-1" })
    const retry = await call(connected, "placeOrder", { lines, idempotencyKey: "cart-1" })

    expect(retry.structuredContent).toEqual(first.structuredContent)
    expect(connected.orders.snapshot().size).toBe(1)
  })

  it("places a second order for another key, and one per call when there is no key", async () => {
    const connected = await start()
    await call(connected, "placeOrder", { lines, idempotencyKey: "cart-1" })
    await call(connected, "placeOrder", { lines, idempotencyKey: "cart-2" })
    await call(connected, "placeOrder", { lines })
    await call(connected, "placeOrder", { lines })
    expect(connected.orders.snapshot().size).toBe(4)
  })

  it("keeps one client key on two tools from colliding", async () => {
    const connected = await start()
    const placed = await call(connected, "placeOrder", { lines, idempotencyKey: "k" })
    const cancelled = await call(connected, "cancelOrder", { orderId: placed.structuredContent?.id, reason: "customer", idempotencyKey: "k" })
    expect(cancelled.structuredContent).toMatchObject({ status: "cancelled" })
  })

  it("rejects an empty idempotencyKey", async () => {
    const connected = await start()
    const rejected = await call(connected, "placeOrder", { lines, idempotencyKey: "" })
    expect(rejected).toMatchObject({ isError: true, structuredContent: { error: "InvalidInput" } })
    expect(connected.orders.snapshot().size).toBe(0)
  })
})

describe("authorization", () => {
  it("rejects a write the authorizer denies, before it runs, and still serves reads", async () => {
    const connected = await start({ authorize: () => false })

    const denied = await call(connected, "placeOrder", { lines })
    expect(denied).toMatchObject({ isError: true, structuredContent: { error: "Forbidden" } })
    expect(connected.orders.snapshot().size).toBe(0)

    const read = await call(connected, "getOrder", { orderId: "o-1" })
    expect(read.structuredContent).toEqual({ error: "OrderNotFound" })
  })

  it("asks the authorizer about the tool being called, and only for tools that write", async () => {
    const asked: string[] = []
    const connected = await start({
      authorize: ({ tool }) => {
        asked.push(tool)
        return true
      },
    })
    await call(connected, "getOrder", { orderId: "o-1" })
    await call(connected, "cancelOrder", { orderId: "o-1", reason: "customer" })
    expect(asked).toEqual(["cancelOrder"])
  })

  it("denies a write when the authorizer throws", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined)
    const connected = await start({
      authorize: () => {
        throw new Error("token store is down")
      },
    })
    const denied = await call(connected, "placeOrder", { lines })
    expect(denied).toMatchObject({ isError: true, structuredContent: { error: "Forbidden" } })
    expect(connected.orders.snapshot().size).toBe(0)
  })
})
