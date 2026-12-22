import { Effect } from "effect"
import { HttpServerRequest, HttpServerResponse } from "effect/http"
import type { Socket } from "effect/socket"

/** A WebSocket endpoint: `GET path` upgrades the request and hands the open socket to `serve` until it closes. */
export type SocketRoute = {
  readonly path: `/${string}`
  readonly serve: (socket: Socket.Socket) => Effect.Effect<void>
}

export const socketRoute = (path: SocketRoute["path"], serve: SocketRoute["serve"]): SocketRoute => ({ path, serve })

/** A plain HTTP request to a socket route (no upgrade) is answered `426`. */
export const serveSocketRoute = ({ serve }: SocketRoute) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    const socket = yield* request.upgrade
    yield* serve(socket)
    return HttpServerResponse.empty()
  }).pipe(
    Effect.catch(() => Effect.succeed(HttpServerResponse.jsonUnsafe({ error: "UpgradeRequired" }, { status: 426 }))),
  )
