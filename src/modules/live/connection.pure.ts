import type { OrderId } from "../../shared/brand.pure.ts"
import type { CancelReason, Order, OrderEvent } from "../orders/index.pure.ts"
import { errorMessage, type ClientMessage, type ServerMessage } from "./messages.pure.ts"

/** An event of one order and the version the order had once it was applied. */
export type VersionedEvent = { readonly event: OrderEvent; readonly version: number }

/** What a connection knows about one order it follows. */
export type Following = {
  /** The version of the last message sent for this order; `undefined` until the snapshot has been sent. */
  readonly lastSeenVersion: number | undefined
  /** Events that arrived before the snapshot, in arrival order. */
  readonly pending: readonly VersionedEvent[]
}

export type Conn = { readonly subscribed: ReadonlyMap<OrderId, Following> }

/** What the shell must do for the connection; each one answers back through `onSnapshot`, `onSnapshotFailed` or `onCommandFailed`. */
export type Command =
  | { readonly kind: "subscribeTopic"; readonly orderId: OrderId }
  | { readonly kind: "unsubscribeTopic"; readonly orderId: OrderId }
  | { readonly kind: "loadSnapshot"; readonly orderId: OrderId }
  | { readonly kind: "runCancel"; readonly orderId: OrderId; readonly reason: CancelReason }

export type Output = { readonly kind: "send"; readonly message: ServerMessage } | Command

export type Step = readonly [Conn, readonly Output[]]

export const emptyConn: Conn = { subscribed: new Map() }

const send = (message: ServerMessage): Output => ({ kind: "send", message })

const following = (conn: Conn, orderId: OrderId, next: Following | undefined): Conn => {
  const others = [...conn.subscribed].filter(([id]) => id !== orderId)
  return { subscribed: new Map(next === undefined ? others : [...others, [orderId, next]]) }
}

const eventMessage = (orderId: OrderId, { event, version }: VersionedEvent): Output =>
  send({ type: "event", orderId, event, version })

/**
 * Subscribing is two steps whose order is the whole protocol: first join the order's topic, so that every later
 * change reaches this connection, and only then read the snapshot. A change made between the two is in the
 * snapshot, in the topic, or both, and never in neither.
 */
const subscribe = (conn: Conn, orderId: OrderId): Step =>
  conn.subscribed.has(orderId)
    ? [conn, []]
    : [
        following(conn, orderId, { lastSeenVersion: undefined, pending: [] }),
        [
          { kind: "subscribeTopic", orderId },
          { kind: "loadSnapshot", orderId },
        ],
      ]

const unsubscribe = (conn: Conn, orderId: OrderId): Step =>
  conn.subscribed.has(orderId) ? [following(conn, orderId, undefined), [{ kind: "unsubscribeTopic", orderId }]] : [conn, []]

export const onClientMessage = (conn: Conn, message: ClientMessage): Step => {
  switch (message.type) {
    case "subscribe":
      return subscribe(conn, message.orderId)
    case "unsubscribe":
      return unsubscribe(conn, message.orderId)
    case "cancel":
      return [conn, [{ kind: "runCancel", orderId: message.orderId, reason: message.reason }]]
  }
}

/** The buffered events the snapshot does not already contain, in version order and each version once. */
const eventsAfter = (pending: readonly VersionedEvent[], version: number): readonly VersionedEvent[] =>
  [...pending]
    .sort((left, right) => left.version - right.version)
    .reduce<readonly VersionedEvent[]>(
      (kept, candidate) => (candidate.version > (kept.at(-1)?.version ?? version) ? [...kept, candidate] : kept),
      [],
    )

/** Sends the snapshot, then the buffered events newer than it. A snapshot nobody is waiting for is ignored. */
export const onSnapshot = (conn: Conn, orderId: OrderId, order: Order, version: number): Step => {
  const current = conn.subscribed.get(orderId)
  if (current === undefined || current.lastSeenVersion !== undefined) return [conn, []]
  const flushed = eventsAfter(current.pending, version)
  return [
    following(conn, orderId, { lastSeenVersion: flushed.at(-1)?.version ?? version, pending: [] }),
    [send({ type: "snapshot", orderId, order, version }), ...flushed.map((entry) => eventMessage(orderId, entry))],
  ]
}

/** Buffers the event until the snapshot is out, then forwards it if it is newer than everything sent so far. */
export const onOrderEvent = (conn: Conn, orderId: OrderId, event: OrderEvent, version: number): Step => {
  const current = conn.subscribed.get(orderId)
  if (current === undefined) return [conn, []]
  if (current.lastSeenVersion === undefined) {
    return [following(conn, orderId, { ...current, pending: [...current.pending, { event, version }] }), []]
  }
  if (version <= current.lastSeenVersion) return [conn, []]
  return [following(conn, orderId, { ...current, lastSeenVersion: version }), [eventMessage(orderId, { event, version })]]
}

/** The snapshot could not be loaded (no such order, or the store did not answer): the subscription is dropped. */
export const onSnapshotFailed = (conn: Conn, orderId: OrderId, failure: { readonly tag: string }): Step => {
  const current = conn.subscribed.get(orderId)
  if (current === undefined || current.lastSeenVersion !== undefined) return [conn, []]
  return [
    following(conn, orderId, undefined),
    [{ kind: "unsubscribeTopic", orderId }, send(errorMessage(failure.tag, "The order could not be loaded.", orderId))],
  ]
}

/** A command the client sent was refused or failed; the connection stays as it is. */
export const onCommandFailed = (conn: Conn, orderId: OrderId, failure: { readonly tag: string }): Step => [
  conn,
  [send(errorMessage(failure.tag, "The command could not be carried out.", orderId))],
]

/** A frame that is not a valid message. */
export const onInvalidFrame = (conn: Conn, message: string): Step => [conn, [send(errorMessage("InvalidMessage", message))]]

/** The topics the connection has to leave when it closes. */
export const subscribedOrders = (conn: Conn): readonly OrderId[] => [...conn.subscribed.keys()]
