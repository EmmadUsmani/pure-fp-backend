import type { Result } from "@pure-fp-backend/framework"
import { OrderId, Cents, Quantity, Sku, HoldId, ChargeId, ShipmentId } from "../../shared/brand.pure.ts"
import {
  emptyConn,
  onClientMessage,
  onOrderEvent,
  onSnapshot,
  type Command,
  type Conn,
  type Output,
  type VersionedEvent,
} from "./connection.pure.ts"
import type { ServerMessage } from "./messages.pure.ts"
import { evolve, type Order, type OrderEvent } from "../orders/index.pure.ts"

/**
 * One client subscribes to one order while the order keeps changing. The real pure protocol from
 * `connection.pure.ts` decides what the connection sends; the model plays the shell around it:
 * it runs the commands the protocol asks for, one after the other, and lets the order change, the
 * topic deliver events and the snapshot arrive in any order between them.
 */

/** The pools are literals that satisfy the brand constructors, so the cast never hides a failure. */
const unwrap = <A>(result: Result<unknown, A>): A => (result as { readonly value: A }).value

const orderId = unwrap(OrderId("o1"))

const history: readonly OrderEvent[] = [
  {
    type: "OrderPlaced",
    orderId,
    lines: [{ sku: unwrap(Sku("a")), quantity: unwrap(Quantity(2)), unitPriceCents: unwrap(Cents(500)) }],
    totalCents: unwrap(Cents(1000)),
  },
  { type: "OrderReserved", holdIds: [unwrap(HoldId("h1"))] },
  { type: "OrderPaid", chargeId: unwrap(ChargeId("c1")) },
  { type: "OrderShipped", shipmentId: unwrap(ShipmentId("s1")) },
]

/** The order after its first `version` events: version 1 is the order as placed. */
const orderAt = (version: number): Order | undefined => history.slice(0, version).reduce(evolve, undefined)

const lastVersion = history.length

type Snapshot = { readonly order: Order; readonly version: number }

/** The order's version in the store. The order is placed (version 1) before the client connects. */
let version = 1
let conn: Conn = emptyConn
let subscribeSent = false
/** What the shell still has to do for the connection, oldest first; it runs them one at a time. */
let commands: readonly Command[] = []
/** Whether the hub has put the connection on the order's topic: only then do published events reach it. */
let onTopic = false
/** Events published while the connection was on the topic and not yet handed to it, oldest first. */
let inbox: readonly VersionedEvent[] = []
/** A snapshot the shell has read from the store and not yet handed to the connection. */
let loaded: Snapshot | undefined = undefined
/** Everything the client has received, in order. */
let received: readonly ServerMessage[] = []

const apply = (step: readonly [Conn, readonly Output[]]): void => {
  const [next, outputs] = step
  conn = next
  commands = [...commands, ...outputs.filter((output): output is Command => output.kind !== "send")]
  received = [
    ...received,
    ...outputs.flatMap((output) => (output.kind === "send" ? [output.message] : [])),
  ]
}

/**
 * The client asks to follow the order.
 * @fair
 */
export const subscribe = () => {
  if (subscribeSent) return
  subscribeSent = true
  apply(onClientMessage(conn, { type: "subscribe", orderId }))
}

/**
 * The order changes: its version goes up and an event is published to the topic, which only delivers it to connections already on it.
 * @fair
 */
export const update = () => {
  if (version >= lastVersion) return
  version += 1
  const event = history[version - 1]
  if (onTopic && event !== undefined) inbox = [...inbox, { event, version }]
}

/**
 * The shell runs the connection's next command: joining the topic takes effect at once, and loading the snapshot reads the order as it is now.
 * @fair
 */
export const runCommand = () => {
  const [command, ...rest] = commands
  if (command === undefined) return
  commands = rest
  if (command.kind === "subscribeTopic") onTopic = true
  if (command.kind === "loadSnapshot") {
    const order = orderAt(version)
    if (order !== undefined) loaded = { order, version }
  }
}

/**
 * The topic hands the connection its oldest event.
 * @fair
 */
export const deliverEvent = () => {
  const [next, ...rest] = inbox
  if (next === undefined) return
  inbox = rest
  apply(onOrderEvent(conn, orderId, next.event, next.version))
}

/**
 * The shell hands the connection the snapshot it loaded.
 * @fair
 */
export const deliverSnapshot = () => {
  if (loaded === undefined) return
  const snapshot = loaded
  loaded = undefined
  apply(onSnapshot(conn, orderId, snapshot.order, snapshot.version))
}

const snapshotReceived = () => {
  const [first] = received
  return first?.type === "snapshot" ? first : undefined
}

const eventsReceived = () => received.flatMap((message) => (message.type === "event" ? [message] : []))

/** A snapshot is the first thing the client receives, and it is the order as it was at its version. */
export const snapshotIsTheOrderAtItsVersion = () => {
  if (received.length === 0) return true
  const snapshot = snapshotReceived()
  return snapshot !== undefined && JSON.stringify(snapshot.order) === JSON.stringify(orderAt(snapshot.version))
}

/** After the snapshot, the events are the next versions one by one: none missing, none twice, none out of order, each the real event of that version. */
export const eventsFollowTheSnapshotWithoutGaps = () => {
  const snapshot = snapshotReceived()
  if (snapshot === undefined) return received.length === 0
  return eventsReceived().every(
    (message, index) =>
      message.version === snapshot.version + index + 1 &&
      JSON.stringify(message.event) === JSON.stringify(history[message.version - 1]),
  )
}

/** The client's view, the snapshot with its events applied, is the order at some version that has existed, never ahead of the store. */
export const viewIsAPrefixOfTheHistory = () => {
  const snapshot = snapshotReceived()
  if (snapshot === undefined) return true
  const view = eventsReceived().reduce<Order | undefined>((state, message) => evolve(state, message.event), snapshot.order)
  const viewVersion = snapshot.version + eventsReceived().length
  return viewVersion <= version && JSON.stringify(view) === JSON.stringify(orderAt(viewVersion))
}

/** @eventually */
export const viewCatchesUp = () => {
  const snapshot = snapshotReceived()
  return snapshot !== undefined && snapshot.version + eventsReceived().length === lastVersion
}
