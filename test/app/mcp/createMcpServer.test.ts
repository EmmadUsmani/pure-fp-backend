import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { afterEach, describe, expect, it, vi } from "vitest"
import { createMcpServer, jsonReply, tool, type McpToolInput } from "../../../app/mcp/index.ts"
import { handler } from "../../../app/runtime/index.ts"
import { ok } from "../../../core/result.ts"
import { call, defineRequest, defineWorkflow } from "../../../core/workflow/index.ts"

const Record = defineRequest<{ readonly text: string }, never, string>()("test/Record")
const echo = defineWorkflow({ name: "test.echo" }, (input: { readonly text: string }) => call(Record.make({ text: input.text })))

const textInput: McpToolInput<{ readonly text: string }> = {
  "~standard": {
    version: 1,
    vendor: "test",
    validate: (value) =>
      typeof value === "object" && value !== null && "text" in value && typeof value.text === "string"
        ? { value: { text: value.text } }
        : { issues: [{ message: "text must be a string" }] },
  },
}

const echoTool = (name: string, writes: boolean) =>
  tool({
    name,
    description: "Echoes.",
    input: textInput,
    inputJsonSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
    workflow: echo,
    respond: (result) => jsonReply(result.ok ? { text: result.value } : { error: "no" }),
    writes,
  })

const connect = async (tools = [echoTool("read", false), echoTool("write", true)], sessionId?: string) => {
  const workflowIds: string[] = []
  const server = createMcpServer({
    tools,
    handlers: handler(Record, async ({ text }, { workflowId }) => {
      workflowIds.push(workflowId)
      return ok(text)
    }),
    authorize: () => true,
  })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  if (sessionId !== undefined) serverTransport.sessionId = sessionId
  const client = new Client({ name: "test-client", version: "0.0.0" })
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
  return { client, workflowIds }
}

const open: Client[] = []
afterEach(async () => {
  await Promise.all(open.splice(0).map((client) => client.close()))
})
const start = async (...args: Parameters<typeof connect>) => {
  const connected = await connect(...args)
  open.push(connected.client)
  return connected
}

describe("createMcpServer", () => {
  it("names a call's workflow after the tool, this server instance and the JSON-RPC request id", async () => {
    const { client, workflowIds } = await start()
    await client.callTool({ name: "write", arguments: { text: "a" } })
    await client.callTool({ name: "write", arguments: { text: "b" } })

    const [first, second] = workflowIds
    expect(first).toMatch(/^mcp:write:[0-9a-f-]{36}:\d+$/)
    expect(second).not.toBe(first)
    expect(second?.replace(/\d+$/, "")).toBe(first?.replace(/\d+$/, ""))
  })

  it("does not let two server instances share request ids: both clients count from the same number", async () => {
    const one = await start()
    const two = await start()
    await one.client.callTool({ name: "write", arguments: { text: "a" } })
    await two.client.callTool({ name: "write", arguments: { text: "a" } })
    expect(one.workflowIds[0]).not.toBe(two.workflowIds[0])
  })

  it("scopes the request id by the transport's session when there is one", async () => {
    const { client, workflowIds } = await start(undefined, "session-7")
    await client.callTool({ name: "write", arguments: { text: "a" } })
    expect(workflowIds[0]).toMatch(/^mcp:write:session-7:\d+$/)
  })

  it("names a write after its idempotencyKey alone, and strips the key before validation", async () => {
    const { client, workflowIds } = await start()
    const first = await client.callTool({ name: "write", arguments: { text: "a", idempotencyKey: "k1" } })
    await client.callTool({ name: "write", arguments: { text: "a", idempotencyKey: "k1" } })

    expect(workflowIds).toEqual(["mcp:write:key:k1", "mcp:write:key:k1"])
    expect(first.structuredContent).toEqual({ text: "a" })
  })

  it("ignores an idempotencyKey sent to a read tool", async () => {
    const { client, workflowIds } = await start()
    await client.callTool({ name: "read", arguments: { text: "a", idempotencyKey: "k1" } })
    expect(workflowIds[0]).toMatch(/^mcp:read:[0-9a-f-]{36}:\d+$/)
  })

  it("answers a workflow that throws with isError and its workflow id, not its message", async () => {
    const boom = tool({
      name: "boom",
      description: "Crashes.",
      input: textInput,
      inputJsonSchema: { type: "object" },
      workflow: defineWorkflow({ name: "test.boom" }, function* (input: { readonly text: string }): Generator<never, string, unknown> {
        yield* [] as never[]
        throw new Error(`secret detail ${input.text}`)
      }),
      respond: () => jsonReply({}),
      writes: false,
    })
    const { client } = await start([boom])
    const reply = await client.callTool({ name: "boom", arguments: { text: "a" } })
    expect(reply.isError).toBe(true)
    expect(JSON.stringify(reply)).not.toContain("secret detail")
    expect(reply.structuredContent).toEqual({ error: "Internal", workflowId: expect.stringMatching(/^mcp:boom:/) as unknown })
  })
})

describe("tool", () => {
  const definition = { description: "d", input: textInput, workflow: echo, respond: () => jsonReply({}), writes: false }

  it("needs a JSON Schema from somewhere", () => {
    expect(() => tool({ ...definition, name: "t" })).toThrow(/give inputJsonSchema/)
  })

  it("takes the JSON Schema from an input that can describe itself, unless one is given", () => {
    const describing: McpToolInput<{ readonly text: string }> = {
      "~standard": { ...textInput["~standard"], jsonSchema: { input: () => ({ type: "object", title: "derived" }) } },
    }
    expect(tool({ ...definition, name: "t", input: describing }).inputSchema).toEqual({ type: "object", title: "derived" })
    expect(tool({ ...definition, name: "t", input: describing, inputJsonSchema: { type: "object", title: "given" } }).inputSchema).toEqual({
      type: "object",
      title: "given",
    })
  })

  it("only describes objects, as MCP requires", () => {
    expect(() => tool({ ...definition, name: "t", inputJsonSchema: { type: "string" } })).toThrow(/of type "object"/)
  })

  it("adds idempotencyKey to a write tool's properties and keeps the others", () => {
    const written = tool({ ...definition, name: "t", writes: true, inputJsonSchema: { type: "object", properties: { text: { type: "string" } } } })
    expect(Object.keys(written.inputSchema.properties as object)).toEqual(["text", "idempotencyKey"])
  })
})

describe("createMcpServer options", () => {
  it("refuses two tools with the same name", () => {
    expect(() => createMcpServer({ tools: [echoTool("same", false), echoTool("same", true)], handlers: {} })).toThrow(/unique/)
  })
})

describe("the default authorizer", () => {
  afterEach(() => vi.unstubAllEnvs())

  const callWrite = async () => {
    const server = createMcpServer({ tools: [echoTool("write", true)], handlers: handler(Record, async ({ text }) => ok(text)) })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: "test-client", version: "0.0.0" })
    open.push(client)
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
    return client.callTool({ name: "write", arguments: { text: "a" } })
  }

  it("denies writes while MCP_WRITE_TOKEN is unset", async () => {
    vi.stubEnv("MCP_WRITE_TOKEN", "")
    expect(await callWrite()).toMatchObject({ isError: true, structuredContent: { error: "Forbidden" } })
  })

  it("denies writes that carry no token even when one is configured", async () => {
    vi.stubEnv("MCP_WRITE_TOKEN", "s3cret")
    expect(await callWrite()).toMatchObject({ isError: true, structuredContent: { error: "Forbidden" } })
  })
})
