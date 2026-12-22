import { Effect, Option } from "effect"
import { HttpServerRequest, HttpServerResponse } from "effect/http"
import { Socket } from "effect/socket"
import type { SocketInfo, SocketRoute, WebSocketLike } from "./websocket.ts"

const internalError = 1011

type Connection = {
  readonly socket: WebSocketLike
  /** Hands the client's next text message to the listener. */
  readonly deliver: (text: string) => void
  /** Marks the connection ended and tells the close listeners. */
  readonly ended: () => void
}

/** The callback side of one connection: buffering until a listener exists, and ordered sends through `write`. */
const connection = (write: (frame: string | Socket.CloseEvent) => Promise<void>): Connection => {
  const state: {
    messageListeners: ((text: string) => void)[]
    held: string[]
    closeListeners: (() => void)[]
    closed: boolean
    tail: Promise<void>
  } = { messageListeners: [], held: [], closeListeners: [], closed: false, tail: Promise.resolve() }
  return {
    socket: {
      send: (text) => {
        const sent = state.tail.then(() => (state.closed ? Promise.reject(new Error("The socket is closed.")) : write(text)))
        state.tail = sent.catch(() => undefined)
        return sent
      },
      onMessage: (listener) => {
        state.messageListeners.push(listener)
        for (const text of state.held.splice(0)) listener(text)
      },
      onClose: (listener) => {
        if (state.closed) listener()
        else state.closeListeners.push(listener)
      },
      close: (code, reason) => {
        void write(new Socket.CloseEvent(code, reason)).catch(() => undefined)
      },
    },
    deliver: (text) => {
      if (state.messageListeners.length === 0) state.held.push(text)
      else for (const listener of state.messageListeners) listener(text)
    },
    ended: () => {
      if (state.closed) return
      state.closed = true
      for (const listener of state.closeListeners.splice(0)) listener()
    },
  }
}

const start = (serve: SocketRoute["serve"], socket: WebSocketLike, info: SocketInfo): void => {
  const failed = (thrown: unknown) => {
    console.error("socket route threw", thrown)
    socket.close(internalError, "Internal")
  }
  try {
    void Promise.resolve(serve(socket, info)).catch(failed)
  } catch (thrown) {
    failed(thrown)
  }
}

const infoOf = (request: HttpServerRequest.HttpServerRequest): SocketInfo => {
  const remoteAddress = Option.getOrUndefined(request.remoteAddress)
  return {
    url: Option.getOrElse(HttpServerRequest.toURL(request), () => new URL(request.url, "http://localhost")),
    ...(remoteAddress === undefined ? {} : { remoteAddress }),
  }
}

/** Serves the open socket until it closes: its messages go to the listeners, and the listeners hear when it ends. */
const attach = (socket: Socket.Socket, route: SocketRoute, info: SocketInfo) =>
  Effect.gen(function* () {
    const writer = yield* socket.writer
    const pull = yield* Socket.readerString(socket)
    const attached = connection((frame) => Effect.runPromise(writer.write(frame)))
    start(route.serve, attached.socket, info)
    yield* Effect.forever(
      pull.pipe(Effect.flatMap((batch) => Effect.sync(() => batch.forEach(attached.deliver)))),
    ).pipe(Effect.ensuring(Effect.sync(attached.ended)))
  }).pipe(Effect.scoped, Effect.ignore)

/** A plain HTTP request to a socket route (no upgrade) is answered `426`. */
export const serveSocketRoute = (route: SocketRoute) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    const socket = yield* request.upgrade
    yield* attach(socket, route, infoOf(request))
    return HttpServerResponse.empty()
  }).pipe(
    Effect.catch(() => Effect.succeed(HttpServerResponse.jsonUnsafe({ error: "UpgradeRequired" }, { status: 426 }))),
  )
