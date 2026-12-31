import { createServer } from "node:http"
import type { Server } from "@modelcontextprotocol/sdk/server/index.js"
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js"

export type McpEndpoint = { readonly port: number; readonly close: () => Promise<void> }

/**
 * Streamable HTTP, stateless: each request gets its own server and transport, so a client needs no
 * session and any replica can answer. Bound to the loopback interface unless `host` says otherwise; put a
 * proxy with real authentication in front to expose it.
 */
export const serveHttp = (port: number, makeServer: () => Server, host = "127.0.0.1"): Promise<McpEndpoint> =>
  new Promise((resolve, reject) => {
    const http = createServer((request, response) => {
      if (request.url !== "/mcp") {
        response.writeHead(404).end()
        return
      }
      const server = makeServer()
      const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true })
      response.on("close", () => void Promise.all([transport.close(), server.close()]))
      server.connect(transport).then(
        () => transport.handleRequest(request, response),
        (thrown: unknown) => {
          console.error("mcp request failed", thrown)
          response.writeHead(500).end()
        },
      )
    })
    http.once("error", reject)
    http.listen(port, host, () => {
      const address = http.address()
      resolve({
        port: typeof address === "object" && address !== null ? address.port : port,
        close: () => new Promise((done) => http.close(() => done())),
      })
    })
  })
