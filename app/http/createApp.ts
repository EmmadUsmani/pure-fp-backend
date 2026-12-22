import { createServer } from "node:http"
import { NodeHttpServer } from "@effect/platform-node"
import { err, ok, type Result } from "@pure-fp-backend/framework"
import { Effect, Exit, Layer, Context, Scope } from "effect"
import { HttpRouter, HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http"
import type { Reply, Route, RouteInput, RuntimeConfig } from "./route.ts"
import { serveSocketRoute, type SocketRoute } from "./websocket.ts"

export type AppOptions = RuntimeConfig & {
  /** WebSocket endpoints served next to the routes, each as `GET path`. */
  readonly sockets?: readonly SocketRoute[]
}

export type ListeningServer = {
  /** The port actually bound, which matters when `listen(0)` picked one. */
  readonly port: number
  close(): Promise<void>
}

export type App = {
  /** Serves one request without a socket; the whole app behind a plain Fetch API function. */
  fetch(request: Request): Promise<Response>
  listen(port: number): Promise<ListeningServer>
}

const idempotencyKeyHeader = "idempotency-key"
const workflowIdHeader = "X-Workflow-Id"

const invalidBody = (message: string): Reply => ({ status: 400, body: { error: "InvalidBody", message } })

/** An absent body is `undefined`; anything else must be JSON. */
const parseBody = (text: string): Result<Reply, unknown> => {
  if (text.length === 0) return ok(undefined)
  try {
    return ok(JSON.parse(text) as unknown)
  } catch {
    return err(invalidBody("The request body is not valid JSON."))
  }
}

type RawRequest = Omit<RouteInput, "body"> & { readonly bodyText: string }

const answer = async (
  route: Route,
  config: RuntimeConfig,
  raw: RawRequest,
  workflowId: string,
): Promise<Reply> => {
  const body = parseBody(raw.bodyText)
  if (!body.ok) return body.error
  try {
    return await route.handle({ params: raw.params, query: raw.query, body: body.value }, workflowId, config)
  } catch (thrown) {
    console.error(`route ${route.method} ${route.path} threw`, { workflowId, thrown })
    return { status: 500, body: { error: "Internal", workflowId } }
  }
}

const toResponse = (reply: Reply, workflowId: string) => {
  const options = { status: reply.status, headers: { [workflowIdHeader]: workflowId } }
  return reply.body === undefined
    ? HttpServerResponse.empty(options)
    : HttpServerResponse.jsonUnsafe(reply.body, options)
}

const serveRoute = (route: Route, config: RuntimeConfig) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    const params = yield* HttpRouter.params
    const query = yield* HttpServerRequest.ParsedSearchParams
    const bodyText = yield* request.text
    // Namespaced by route so one client key reused on two routes cannot collide on step keys.
    const clientKey = request.headers[idempotencyKeyHeader]
    const workflowId = clientKey ? `${route.method} ${route.path} ${clientKey}` : crypto.randomUUID()
    const reply = yield* Effect.promise(() => answer(route, config, { params, query, bodyText }, workflowId))
    return toResponse(reply, workflowId)
  })

const notFound = Effect.succeed(HttpServerResponse.jsonUnsafe({ error: "NotFound" }, { status: 404 }))

const appLayer = (routes: readonly Route[], { sockets = [], ...config }: AppOptions) =>
  HttpRouter.addAll([
    ...sockets.map((socket) => HttpRouter.route("GET", socket.path, serveSocketRoute(socket))),
    ...routes.map((route) => HttpRouter.route(route.method, route.path, serveRoute(route, config))),
    HttpRouter.route("*", "/*", notFound),
  ])

const listen = (routes: readonly Route[], config: AppOptions, port: number): Promise<ListeningServer> =>
  Effect.runPromise(
    Effect.gen(function* () {
      const scope = yield* Scope.make()
      const server = HttpRouter.serve(appLayer(routes, config), { disableLogger: true, disableListenLog: true }).pipe(
        Layer.provideMerge(NodeHttpServer.layer(createServer, { port })),
      )
      const services = yield* Layer.buildWithScope(server, scope).pipe(
        Effect.onError(() => Scope.close(scope, Exit.void)),
      )
      const { address } = Context.get(services, HttpServer.HttpServer)
      if (address._tag === "UnixPathAddress") return yield* Effect.die(new Error("expected a TCP address"))
      return {
        port: address.port,
        close: () => Effect.runPromise(Scope.close(scope, Exit.void)),
      }
    }),
  )

/** Binds routes to workflows. Every request runs its route's workflow as an ephemeral run. */
export const createApp = (routes: readonly Route[], options: AppOptions): App => {
  const web = HttpRouter.toWebHandler(appLayer(routes, options), { disableLogger: true })
  return {
    fetch: (request) => web.handler(request),
    listen: (port) => listen(routes, options, port),
  }
}
