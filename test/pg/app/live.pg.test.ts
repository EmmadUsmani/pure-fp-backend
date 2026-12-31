import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { afterEach, describe, expect, it } from "vitest"
import { parseConfig, startApp, type RunningApp } from "../../../app/roles/index.ts"
import { client as httpClient, lines, waitFor } from "../../app/roles/support.ts"
import { connect, quietFor } from "../../app/live/fixtures.ts"
import { databaseUrl, useAppDatabase } from "./support.ts"

useAppDatabase()

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const start = async (role: string, env: Readonly<Record<string, string>> = {}): Promise<RunningApp> => {
  const config = parseConfig([`--role=${role}`], { DATABASE_URL: databaseUrl, PORT: "0", MCP_PORT: "0", PFB_SEED_STOCK: "sku-a=5,sku-b=5", ...env })
  if (!config.ok) throw new Error(config.error)
  const app = await startApp(config.value)
  cleanups.push(() => app.stop())
  return app
}

describe("the live socket of the web role on Postgres without Kafka", () => {
  it("serves snapshots and runs a cancel, but reports no changes: there is no live-event source without Kafka", async () => {
    const app = await start("web")
    const { place, order } = httpClient({ fetch: (request) => fetch(new Request(`http://127.0.0.1:${app.webPort}${new URL(request.url).pathname}`, request)) })
    const placed = await place()
    const socket = await connect(`ws://127.0.0.1:${app.webPort}/orders/live`)
    cleanups.push(() => socket.close())

    socket.send({ type: "subscribe", orderId: placed.id })
    expect(await socket.next()).toMatchObject({ type: "snapshot", orderId: placed.id, version: 1, order: { id: placed.id, status: "pending" } })

    socket.send({ type: "cancel", orderId: placed.id, reason: "customer" })
    await waitFor(async () => ((await order(placed.id)).status === "cancelled" ? true : undefined))
    await quietFor(300)
    expect(socket.unread()).toEqual([])
  })
})

describe("the mcp role on Postgres", () => {
  it("is its own role: it answers tools/list and works on the same database as the web role", async () => {
    const mcp = await start("mcp", { MCP_WRITE_TOKEN: "s3cret" })
    const web = await start("web")
    const mcpClient = new Client({ name: "test-client", version: "0.0.0" })
    await mcpClient.connect(
      new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${mcp.mcpPort}/mcp`), { requestInit: { headers: { Authorization: "Bearer s3cret" } } }),
    )
    cleanups.push(() => mcpClient.close())

    expect((await mcpClient.listTools()).tools).toHaveLength(4)
    const placed = await mcpClient.callTool({ name: "placeOrder", arguments: { lines, idempotencyKey: "cart-1" } })
    const { id } = placed.structuredContent as { readonly id: string }

    const viaHttp = await (await fetch(`http://127.0.0.1:${web.webPort}/orders/${id}`)).json()
    expect(viaHttp).toMatchObject({ id, status: "pending" })
  })
})
