import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { afterEach, describe, expect, it } from "vitest"
import { bearerTokenAuthorizer, createMcpServer } from "@pure-fp-backend/framework/mcp"
import { parsePort, serveHttp, type McpEndpoint } from "../../mcp/main.ts"
import { tools } from "../../mcp/tools.ts"
import { handlersOn, lines, type CalledTool } from "./fixtures.ts"

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()))
})

const serve = async () => {
  const { handlers, orders } = handlersOn()
  const authorize = bearerTokenAuthorizer("s3cret")
  const endpoint: McpEndpoint = await serveHttp(0, () => createMcpServer({ tools, handlers, authorize }))
  cleanups.push(endpoint.close)
  const clientWith = async (headers: Record<string, string>) => {
    const client = new Client({ name: "test-client", version: "0.0.0" })
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${endpoint.port}/mcp`), { requestInit: { headers } }))
    cleanups.push(() => client.close())
    return client
  }
  return { orders, clientWith }
}

describe("MCP over Streamable HTTP", () => {
  it("lists the tools and serves a read without a token", async () => {
    const { clientWith } = await serve()
    const client = await clientWith({})
    expect((await client.listTools()).tools).toHaveLength(4)
    const read = (await client.callTool({ name: "getOrder", arguments: { orderId: "o-1" } })) as CalledTool
    expect(read).toMatchObject({ isError: true, structuredContent: { error: "OrderNotFound" } })
  })

  it("rejects a write without the bearer token and runs it with it", async () => {
    const { clientWith, orders } = await serve()

    const anonymous = await clientWith({})
    expect(await anonymous.callTool({ name: "placeOrder", arguments: { lines } })).toMatchObject({
      isError: true,
      structuredContent: { error: "Forbidden" },
    })
    const wrong = await clientWith({ Authorization: "Bearer nope" })
    expect(await wrong.callTool({ name: "placeOrder", arguments: { lines } })).toMatchObject({ isError: true })
    expect(orders.snapshot().size).toBe(0)

    const authorized = await clientWith({ Authorization: "Bearer s3cret" })
    const placed = (await authorized.callTool({ name: "placeOrder", arguments: { lines, idempotencyKey: "cart-1" } })) as CalledTool
    expect(placed.structuredContent).toMatchObject({ status: "pending" })
    expect(orders.snapshot().size).toBe(1)
  })

  it("dedupes a retry with the same idempotencyKey even from another connection", async () => {
    const { clientWith, orders } = await serve()
    const first = await (await clientWith({ Authorization: "Bearer s3cret" })).callTool({ name: "placeOrder", arguments: { lines, idempotencyKey: "cart-1" } })
    const retry = await (await clientWith({ Authorization: "Bearer s3cret" })).callTool({ name: "placeOrder", arguments: { lines, idempotencyKey: "cart-1" } })
    expect(retry.structuredContent).toEqual(first.structuredContent)
    expect(orders.snapshot().size).toBe(1)
  })

  it("answers 404 for any other path", async () => {
    const endpoint = await serveHttp(0, () => createMcpServer({ tools, handlers: {} }))
    cleanups.push(endpoint.close)
    expect((await fetch(`http://127.0.0.1:${endpoint.port}/other`)).status).toBe(404)
  })
})

describe("parsePort", () => {
  it("is undefined without --http, the port with it, and an error for anything else", () => {
    expect(parsePort([])).toEqual({ ok: true, value: undefined })
    expect(parsePort(["--http", "8080"])).toEqual({ ok: true, value: 8080 })
    expect(parsePort(["--http", "x"]).ok).toBe(false)
    expect(parsePort(["--http", "70000"]).ok).toBe(false)
    expect(parsePort(["--nope"]).ok).toBe(false)
  })
})
