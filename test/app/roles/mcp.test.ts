import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { afterEach, describe, expect, it } from "vitest"
import { parseConfig, startApp } from "../../../app/roles/index.ts"
import { lines } from "./support.ts"

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const startWith = async (env: Readonly<Record<string, string>>) => {
  const config = parseConfig([], { PORT: "0", MCP_PORT: "0", PFB_SEED_STOCK: "sku-a=5,sku-b=5", ...env })
  if (!config.ok) throw new Error(config.error)
  const app = await startApp(config.value)
  cleanups.push(() => app.stop())
  return app
}

const mcpClient = async (port: number | undefined, headers: Record<string, string> = {}): Promise<Client> => {
  const client = new Client({ name: "test-client", version: "0.0.0" })
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), { requestInit: { headers } }))
  cleanups.push(() => client.close())
  return client
}

describe("the mcp role, in memory as part of --role=all", () => {
  it("answers tools/list over Streamable HTTP", async () => {
    const app = await startWith({})

    const { tools } = await (await mcpClient(app.mcpPort)).listTools()

    expect(tools.map(({ name }) => name).toSorted()).toEqual(["cancelOrder", "getOrder", "getWorkflowStatus", "placeOrder"])
  })

  it("answers plain JSON-RPC on /mcp, and nothing on any other path", async () => {
    const app = await startWith({})

    const response = await fetch(`http://127.0.0.1:${app.mcpPort}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    })

    expect(response.status).toBe(200)
    expect(((await response.json()) as { readonly result: { readonly tools: readonly unknown[] } }).result.tools).toHaveLength(4)
    expect((await fetch(`http://127.0.0.1:${app.mcpPort}/other`)).status).toBe(404)
  })

  it("shares the application's orders with the web role, and denies a write without the token", async () => {
    const app = await startWith({ MCP_WRITE_TOKEN: "s3cret" })

    const anonymous = await mcpClient(app.mcpPort)
    expect(await anonymous.callTool({ name: "placeOrder", arguments: { lines } })).toMatchObject({ isError: true, structuredContent: { error: "Forbidden" } })

    const authorized = await mcpClient(app.mcpPort, { Authorization: "Bearer s3cret" })
    const placed = await authorized.callTool({ name: "placeOrder", arguments: { lines, idempotencyKey: "cart-1" } })
    const { id } = placed.structuredContent as { readonly id: string }
    const viaHttp = await (await fetch(`http://127.0.0.1:${app.webPort}/orders/${id}`)).json()
    expect(viaHttp).toMatchObject({ id, status: expect.stringMatching(/pending|reserved/) as string })
  })
})
