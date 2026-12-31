import { parseArgs } from "node:util"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import { err, ok, type Result } from "@pure-fp-backend/framework"
import { bearerTokenAuthorizer, createMcpServer, type Authorizer } from "@pure-fp-backend/framework/mcp"
import { openHandlers } from "../roles/index.ts"
import { serveHttp } from "./http.ts"
import { tools } from "./tools.ts"

export { serveHttp, type McpEndpoint } from "./http.ts"

type Environment = Readonly<Record<string, string | undefined>>

export const usage = [
  "usage: node src/app/mcp/main.ts [--http <port>]",
  "",
  "  (no flag)      serve MCP over stdio, for a client that starts this process",
  "  --http <port>  serve Streamable HTTP at http://127.0.0.1:<port>/mcp",
  "",
  "Environment: DATABASE_URL (Postgres; otherwise memory), MCP_WRITE_TOKEN (without it the tools that write are denied).",
  "Over HTTP a write call must send `Authorization: Bearer <MCP_WRITE_TOKEN>`; over stdio, setting MCP_WRITE_TOKEN is what allows writes.",
].join("\n")

/** The port of `--http`, or undefined for stdio. */
export const parsePort = (argv: readonly string[]): Result<string, number | undefined> => {
  try {
    const { values } = parseArgs({ args: [...argv], options: { http: { type: "string" } } })
    if (values.http === undefined) return ok(undefined)
    const port = Number(values.http)
    return Number.isInteger(port) && port >= 0 && port <= 65_535 ? ok(port) : err(`--http expects a port, got "${values.http}"`)
  } catch (error) {
    return err(error instanceof Error ? error.message : String(error))
  }
}

/** stdio has no per-request credentials: the process that started this server is the caller, and it opts in to writes by setting the token. */
const stdioAuthorizer =
  (environment: Environment): Authorizer =>
  () =>
    (environment.MCP_WRITE_TOKEN ?? "") !== ""

/** Starts the server on stdio or HTTP and resolves once it is serving; the process then lives until stdin closes or it is signalled. */
export const main = async (argv: readonly string[], environment: Environment): Promise<0 | 2> => {
  const port = parsePort(argv)
  if (!port.ok) {
    console.error(`error: ${port.error}\n\n${usage}`)
    return 2
  }
  const { handlers, close } = openHandlers(environment)
  const makeServer = (authorize: Authorizer) => () => createMcpServer({ tools, handlers, authorize })
  if (port.value === undefined) {
    const server = makeServer(stdioAuthorizer(environment))()
    server.onclose = () => void close()
    await server.connect(new StdioServerTransport())
    return 0
  }
  const endpoint = await serveHttp(port.value, makeServer(bearerTokenAuthorizer(environment.MCP_WRITE_TOKEN)))
  console.error(`MCP over HTTP on http://127.0.0.1:${endpoint.port}/mcp`)
  const shutDown = () => void endpoint.close().then(close).then(() => process.exit(0))
  process.once("SIGINT", shutDown)
  process.once("SIGTERM", shutDown)
  return 0
}

if (import.meta.main) {
  const exitCode = await main(process.argv.slice(2), process.env)
  if (exitCode !== 0) process.exitCode = exitCode
}
