import { createServer } from "node:http"
import { NodeHttpServer } from "@effect/platform-node"
import { Effect, Exit, Layer, Context, Option, Scope } from "effect"
import { HttpRouter, HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http"
import { err, ok, type Result } from "../core/index.pure.ts"
import type { Reply, Route, RouteInput, RuntimeConfig } from "./route.ts"
import { serveSocketRoute } from "./serveSocketRoute.ts"
import type { SocketRoute } from "./websocket.ts"

/** What a raw handler knows about the connection besides the request. */
export type RawHandlerInfo = {
  /** The peer's address; `undefined` for a request handed to `fetch`, which has no connection. */
  readonly remoteAddress?: string
}

/**
 * A handler of plain Fetch API requests and responses, for what workflow routes do not serve: HTML pages, streams,
 * anything that reads the headers or the peer. Answers `undefined` to leave the request to the next handler and then
 * to the routes. A handler that reads the request body and then answers `undefined` leaves the routes an empty one.
 */
export type RawHandler = (request: Request, info: RawHandlerInfo) => Promise<Response | undefined>

export type AppOptions = RuntimeConfig & {
  /** WebSocket endpoints served next to the routes, each as `GET path`. */
  readonly sockets?: readonly SocketRoute[]
  /**
   * Raw handlers, tried in order before the route table for every request of any method and path, WebSocket upgrades
   * included. The first one to answer wins; one that throws answers `500`.
   */
  readonly fetchHandlers?: readonly RawHandler[]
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

const internalError = () => HttpServerResponse.jsonUnsafe({ error: "Internal" }, { status: 500 })

/** The first response a raw handler gives, or `undefined` when none of them takes the request. */
const firstAnswer = async (handlers: readonly RawHandler[], request: Request, info: RawHandlerInfo) => {
  try {
    for (const handler of handlers) {
      const response = await handler(request, info)
      if (response !== undefined) return HttpServerResponse.fromWeb(response)
    }
    return undefined
  } catch (thrown) {
    console.error(`raw handler for ${request.method} ${request.url} threw`, thrown)
    return internalError()
  }
}

/** Asks the raw handlers before the router sees the request. */
const rawHandlers = (handlers: readonly RawHandler[]) =>
  HttpRouter.middleware(
    (routed) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        const web = yield* HttpServerRequest.toWeb(request).pipe(Effect.orDie)
        const remoteAddress = Option.getOrUndefined(request.remoteAddress)
        const answered = yield* Effect.promise(() => firstAnswer(handlers, web, remoteAddress === undefined ? {} : { remoteAddress }))
        return answered ?? (yield* routed)
      }),
    { global: true },
  )

const appLayer = (routes: readonly Route[], { sockets = [], fetchHandlers = [], ...config }: AppOptions) => {
  const table = HttpRouter.addAll([
    ...sockets.map((socket) => HttpRouter.route("GET", socket.path, serveSocketRoute(socket))),
    ...routes.map((route) => HttpRouter.route(route.method, route.path, serveRoute(route, config))),
    HttpRouter.route("*", "/*", notFound),
  ])
  return fetchHandlers.length === 0 ? table : Layer.merge(table, rawHandlers(fetchHandlers))
}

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
