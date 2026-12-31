import type { OrderId } from "../../shared/brand.pure.ts"
import {
  emptyConn,
  onClientMessage,
  onOrderEvent,
  onSnapshot,
  type Conn,
  type Output,
} from "./connection.pure.ts"
import type { ServerMessage } from "./messages.pure.ts"
import type { OrderEvent } from "../orders/index.pure.ts"
import { chargeId, orderId, pending } from "../orders/orders.fixtures.ts"

export const o1: OrderId = orderId("o-1")
export const o2: OrderId = orderId("o-2")

/** An event that is told apart from the others by its version alone. */
export const eventAt = (version: number): OrderEvent => ({ type: "OrderPaid", chargeId: chargeId(`c-${version}`) })

export const order = pending

/** Something that happens to a connection, for tests that replay a sequence of them. */
export type Happening =
  | { readonly tag: "subscribe"; readonly orderId: OrderId }
  | { readonly tag: "event"; readonly orderId: OrderId; readonly version: number }
  | { readonly tag: "snapshot"; readonly orderId: OrderId; readonly version: number }

const apply = (conn: Conn, happening: Happening) => {
  switch (happening.tag) {
    case "subscribe":
      return onClientMessage(conn, { type: "subscribe", orderId: happening.orderId })
    case "event":
      return onOrderEvent(conn, happening.orderId, eventAt(happening.version), happening.version)
    case "snapshot":
      return onSnapshot(conn, happening.orderId, order, happening.version)
  }
}

/** Feeds the happenings to a connection one by one; every output, in order, and the connection at the end. */
export const play = (happenings: readonly Happening[]): { readonly conn: Conn; readonly outputs: readonly Output[] } =>
  happenings.reduce<{ readonly conn: Conn; readonly outputs: readonly Output[] }>(
    ({ conn, outputs }, happening) => {
      const [next, produced] = apply(conn, happening)
      return { conn: next, outputs: [...outputs, ...produced] }
    },
    { conn: emptyConn, outputs: [] },
  )

export const sent = (outputs: readonly Output[]): readonly ServerMessage[] =>
  outputs.flatMap((output) => (output.kind === "send" ? [output.message] : []))

export const eventVersions = (messages: readonly ServerMessage[]): readonly number[] =>
  messages.flatMap((message) => (message.type === "event" ? [message.version] : []))
