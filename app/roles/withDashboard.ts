import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http"
import { connect } from "node:net"
import type { Duplex } from "node:stream"
import type { DashboardRoutes } from "@pure-fp-backend/framework/dashboard"
import type { App, ListeningServer } from "@pure-fp-backend/framework/http"

const loopback = "127.0.0.1"

/** The request the dashboard sees: method, URL and headers. The dashboard only reads, so the body is never needed. */
const headOf = (incoming: IncomingMessage): Request => {
  const headers = new Headers()
  for (const [name, value] of Object.entries(incoming.headers)) {
    for (const single of Array.isArray(value) ? value : [value]) if (single !== undefined) headers.append(name, single)
  }
  return new Request(new URL(incoming.url ?? "/", `http://${incoming.headers.host ?? "localhost"}`), { method: incoming.method ?? "GET", headers })
}

const sendResponse = async (response: Response, outgoing: ServerResponse): Promise<void> => {
  outgoing.writeHead(response.status, Object.fromEntries(response.headers))
  outgoing.end(Buffer.from(await response.arrayBuffer()))
}

/** Relays the request, body and all, to the application's own server and streams its answer back. */
const forward = (port: number, incoming: IncomingMessage, outgoing: ServerResponse): void => {
  const upstream = httpRequest({ host: loopback, port, method: incoming.method, path: incoming.url, headers: incoming.headers }, (reply) => {
    outgoing.writeHead(reply.statusCode ?? 502, reply.headers)
    reply.pipe(outgoing)
  })
  upstream.on("error", () => {
    if (!outgoing.headersSent) outgoing.writeHead(502)
    outgoing.end()
  })
  incoming.pipe(upstream)
}

/** Relays a WebSocket upgrade: replays the handshake to the application's server and joins the two sockets. */
const forwardUpgrade = (port: number, incoming: IncomingMessage, socket: Duplex, head: Buffer): void => {
  const upstream = connect(port, loopback, () => {
    const headers = incoming.rawHeaders.flatMap((value, index) => (index % 2 === 0 ? [`${value}: ${incoming.rawHeaders[index + 1] ?? ""}`] : []))
    upstream.write([`${incoming.method ?? "GET"} ${incoming.url ?? "/"} HTTP/1.1`, ...headers, "", ""].join("\r\n"))
    upstream.write(head)
    socket.pipe(upstream)
    upstream.pipe(socket)
  })
  upstream.on("error", () => socket.destroy())
  socket.on("error", () => upstream.destroy())
}

/**
 * `app` with the dashboard answering its paths first. `fetch` asks the dashboard before the application. `listen` puts a
 * front server on the port that answers the dashboard's paths itself, with the peer's address so the default
 * authorizer can tell local connections, and relays everything else, WebSocket upgrades included, to the
 * application's own server on a free port of this machine.
 *
 * `createApp` serves only workflow routes that answer JSON, and the dashboard answers HTML and reads the request
 * headers and the peer address, so it cannot be one of them; this goes away once the HTTP binding mounts
 * handlers of its own.
 */
export const withDashboard = (app: App, dashboard: DashboardRoutes): App => ({
  fetch: async (request) => (await dashboard.handle(request)) ?? app.fetch(request),
  listen: async (port): Promise<ListeningServer> => {
    const inner = await app.listen(0)
    const front = createServer((incoming, outgoing) => {
      const answered = (async () => {
        const response = await dashboard.handle(headOf(incoming), incoming.socket.remoteAddress)
        if (response === undefined) forward(inner.port, incoming, outgoing)
        else await sendResponse(response, outgoing)
      })()
      answered.catch(() => {
        if (!outgoing.headersSent) outgoing.writeHead(500)
        outgoing.end()
      })
    })
    front.on("upgrade", (incoming, socket, head) => forwardUpgrade(inner.port, incoming, socket, head))
    const bound = await new Promise<number>((resolve, reject) => {
      front.once("error", reject)
      front.listen(port, () => {
        const address = front.address()
        if (address === null || typeof address === "string") reject(new Error("expected a TCP address"))
        else resolve(address.port)
      })
    }).catch(async (thrown: unknown) => {
      await inner.close()
      throw thrown
    })
    return {
      port: bound,
      close: async () => {
        await new Promise<void>((resolve) => {
          front.close(() => resolve())
          front.closeAllConnections()
        })
        await inner.close()
      },
    }
  },
})
