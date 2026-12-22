import { Server } from "@modelcontextprotocol/sdk/server/index.js"
import { CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError } from "@modelcontextprotocol/sdk/types.js"
import type { Handlers, RetryPolicies } from "@pure-fp-backend/framework/runtime"
import { bearerTokenAuthorizer, type Authorizer, type McpCallContext } from "./authorize.ts"
import { idempotencyKeyArgument, jsonReply, maxIdempotencyKeyLength, type McpReply, type Tool } from "./tool.ts"

export type McpServerOptions = {
  readonly tools: readonly Tool[]
  readonly handlers: Handlers
  readonly policies?: RetryPolicies
  /** Gates the tools that write. Defaults to a bearer token that must equal `MCP_WRITE_TOKEN`; unset denies every write. */
  readonly authorize?: Authorizer
  readonly name?: string
  readonly version?: string
}

const forbidden: McpReply = jsonReply(
  { error: "Forbidden", message: "This tool changes state and the caller is not authorized to use it." },
  { isError: true },
)

const invalidKey: McpReply = jsonReply(
  { error: "InvalidInput", message: `${idempotencyKeyArgument} must be a non-empty string of at most ${maxIdempotencyKeyLength} characters.` },
  { isError: true },
)

const isKey = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= maxIdempotencyKeyLength

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/**
 * The workflow id of a call. A client-supplied key names the operation across retries and sessions.
 * Otherwise the JSON-RPC request id does, scoped by the session (or, with none, by this server
 * instance), because every client starts counting its request ids from the same place.
 */
const workflowIdOf = (tool: string, key: string | undefined, scope: string, requestId: string | number): string =>
  key === undefined ? `mcp:${tool}:${scope}:${requestId}` : `mcp:${tool}:key:${key}`

/**
 * An MCP server whose tools each run one ephemeral workflow. Connect it to a transport:
 * `await server.connect(new StdioServerTransport())`.
 */
export const createMcpServer = ({
  tools,
  handlers,
  policies,
  authorize = bearerTokenAuthorizer(process.env.MCP_WRITE_TOKEN),
  name = "pure-fp-backend",
  version = "0.0.0",
}: McpServerOptions): Server => {
  const byName = new Map(tools.map((tool) => [tool.name, tool]))
  if (byName.size !== tools.length) throw new Error("tool names must be unique")
  const instanceScope = crypto.randomUUID()
  const server = new Server({ name, version }, { capabilities: { tools: {} } })

  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: tools.map(({ name, description, inputSchema, writes }) => ({
      name,
      description,
      inputSchema: inputSchema as { type: "object" },
      annotations: { readOnlyHint: !writes },
    })),
  }))

  server.setRequestHandler(CallToolRequestSchema, async ({ params }, extra) => {
    const found = byName.get(params.name)
    if (found === undefined) throw new McpError(ErrorCode.InvalidParams, `Unknown tool: ${params.name}`)
    const context: McpCallContext = {
      tool: found.name,
      requestId: extra.requestId,
      ...(extra.sessionId === undefined ? {} : { sessionId: extra.sessionId }),
      ...(extra.authInfo === undefined ? {} : { authInfo: extra.authInfo }),
      ...(extra.requestInfo === undefined ? {} : { headers: extra.requestInfo.headers }),
    }
    if (found.writes && !(await isAuthorized(authorize, context))) return forbidden

    const { [idempotencyKeyArgument]: key, ...args } = isRecord(params.arguments) ? params.arguments : {}
    if (found.writes && key !== undefined && !isKey(key)) return invalidKey
    const workflowId = workflowIdOf(found.name, found.writes ? (key as string | undefined) : undefined, extra.sessionId ?? instanceScope, extra.requestId)
    return found.handle(found.writes ? args : (params.arguments ?? {}), workflowId, { handlers, ...(policies === undefined ? {} : { policies }) })
  })

  return server
}

/** An authorizer that throws denies: a broken check must not open the door. */
const isAuthorized = async (authorize: Authorizer, context: McpCallContext): Promise<boolean> => {
  try {
    return await authorize(context)
  } catch (thrown) {
    console.error(`authorizing ${context.tool} threw; denying`, thrown)
    return false
  }
}
