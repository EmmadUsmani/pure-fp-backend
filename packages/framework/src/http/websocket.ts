/**
 * One open WebSocket, as the code serving it sees it: text in, text out. Messages that arrive before `onMessage` is
 * called are held and delivered to the first listener, and a socket that closed before `onClose` is called reports it
 * at once, so a handler may await something before it starts listening.
 */
export type WebSocketLike = {
  /** Sends one text frame; rejects when the socket is closed or the write fails. Frames go out in call order. */
  send(text: string): Promise<void>
  /** Called with each text message the client sends, in order. Binary frames arrive decoded as UTF-8 text. */
  onMessage(listener: (text: string) => void): void
  /** Called once when the connection ends, whoever ended it. */
  onClose(listener: () => void): void
  /** Ends the connection from this side. */
  close(code?: number, reason?: string): void
}

/** What is known about the request that opened the socket. */
export type SocketInfo = {
  readonly url: URL
  /** The peer's address, when the server knows it. */
  readonly remoteAddress?: string
}

/** A WebSocket endpoint: `GET path` upgrades the request and hands the open socket to `serve`. */
export type SocketRoute = {
  readonly path: `/${string}`
  /**
   * Called once the connection is open. The connection lives until it is closed, from either side; when the returned
   * promise rejects (or `serve` throws) the error is logged and the connection is closed with code 1011.
   */
  readonly serve: (socket: WebSocketLike, info: SocketInfo) => Promise<void> | void
}

export const socketRoute = (path: SocketRoute["path"], serve: SocketRoute["serve"]): SocketRoute => ({ path, serve })
