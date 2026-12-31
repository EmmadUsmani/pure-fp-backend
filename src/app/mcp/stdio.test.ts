import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { afterEach, describe, expect, it } from "vitest"
import { lines, type CalledTool } from "./mcp.fixtures.ts"

const clients: Client[] = []
afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()))
})

/** The real entry point, started as a child process the way an MCP client starts a server. */
const spawnServer = async (environment: Record<string, string>) => {
  const client = new Client({ name: "test-client", version: "0.0.0" })
  clients.push(client)
  await client.connect(
    new StdioClientTransport({ command: process.execPath, args: ["src/app/mcp/main.ts"], env: { ...getDefaultEnvironment(), ...environment }, stderr: "ignore" }),
  )
  return client
}

describe("node src/app/mcp/main.ts over stdio", () => {
  it("lists the tools, and denies writes until MCP_WRITE_TOKEN is set", async () => {
    const client = await spawnServer({})
    expect((await client.listTools()).tools.map(({ name }) => name)).toEqual(["getOrder", "placeOrder", "cancelOrder", "getWorkflowStatus"])
    expect(await client.callTool({ name: "placeOrder", arguments: { lines } })).toMatchObject({
      isError: true,
      structuredContent: { error: "Forbidden" },
    })
  })

  it("places and reads an order when MCP_WRITE_TOKEN is set", async () => {
    const client = await spawnServer({ MCP_WRITE_TOKEN: "s3cret" })
    const placed = (await client.callTool({ name: "placeOrder", arguments: { lines } })) as CalledTool
    expect(placed.structuredContent).toMatchObject({ status: "pending", totalCents: 1250 })
    const fetched = (await client.callTool({ name: "getOrder", arguments: { orderId: placed.structuredContent?.id } })) as CalledTool
    expect(fetched.structuredContent).toEqual(placed.structuredContent)
  })
})
