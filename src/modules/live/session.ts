import type { OrderId } from "../../shared/brand.pure.ts"
import type { Order, OrderEvent } from "../orders/index.pure.ts"
import {
  emptyConn,
  onClientMessage,
  onInvalidFrame,
  onCommandFailed,
  onOrderEvent,
  onSnapshot,
  onSnapshotFailed,
  type Conn,
  type Output,
  type Step,
} from "./connection.pure.ts"
import { parseClientMessage } from "./messages.pure.ts"

type Failure = { readonly tag: string }

/** What can happen to a connection. Everything but a frame and a failed cancel belongs to one subscription, named by its epoch. */
export type Input =
  | { readonly tag: "frame"; readonly text: string }
  | { readonly tag: "event"; readonly epoch: number; readonly orderId: OrderId; readonly event: OrderEvent; readonly version: number }
  | { readonly tag: "snapshot"; readonly epoch: number; readonly orderId: OrderId; readonly order: Order; readonly version: number }
  | { readonly tag: "snapshotFailed"; readonly epoch: number; readonly orderId: OrderId; readonly failure: Failure }
  | { readonly tag: "commandFailed"; readonly orderId: OrderId; readonly failure: Failure }

/**
 * The protocol's connection, plus an epoch per subscribed order: each `subscribeTopic` starts a new one. A snapshot or
 * event that a closed subscription was still delivering carries an old epoch and is dropped, so unsubscribing and
 * subscribing again can never take in a snapshot read before the new subscription joined the topic.
 */
export type Session = {
  readonly conn: Conn
  readonly epochs: ReadonlyMap<OrderId, number>
  readonly nextEpoch: number
}

/** An output for the shell to carry out; `epoch` is the subscription a `loadSnapshot` or `subscribeTopic` belongs to. */
export type Task = { readonly output: Output; readonly epoch: number }

export const emptySession: Session = { conn: emptyConn, epochs: new Map(), nextEpoch: 1 }

const protocolStep = (conn: Conn, input: Input): Step => {
  switch (input.tag) {
    case "frame": {
      const parsed = parseClientMessage(input.text)
      return parsed.ok ? onClientMessage(conn, parsed.value) : onInvalidFrame(conn, parsed.error.message)
    }
    case "event":
      return onOrderEvent(conn, input.orderId, input.event, input.version)
    case "snapshot":
      return onSnapshot(conn, input.orderId, input.order, input.version)
    case "snapshotFailed":
      return onSnapshotFailed(conn, input.orderId, input.failure)
    case "commandFailed":
      return onCommandFailed(conn, input.orderId, input.failure)
  }
}

const isStale = (session: Session, input: Input): boolean =>
  "epoch" in input && session.epochs.get(input.orderId) !== input.epoch

const withEpochs = (session: Session, conn: Conn, outputs: readonly Output[]): Session =>
  outputs.reduce<Session>((next, output) => {
    if (output.kind === "subscribeTopic") {
      return { ...next, epochs: new Map([...next.epochs, [output.orderId, next.nextEpoch]]), nextEpoch: next.nextEpoch + 1 }
    }
    if (output.kind === "unsubscribeTopic") {
      return { ...next, epochs: new Map([...next.epochs].filter(([orderId]) => orderId !== output.orderId)) }
    }
    return next
  }, { ...session, conn })

/** Folds one input through the pure protocol; the tasks are what the shell does next, in order. */
export const stepSession = (session: Session, input: Input): readonly [Session, readonly Task[]] => {
  if (isStale(session, input)) return [session, []]
  const [conn, outputs] = protocolStep(session.conn, input)
  const next = withEpochs(session, conn, outputs)
  return [
    next,
    outputs.map((output) => ({
      output,
      epoch: output.kind === "send" ? 0 : (next.epochs.get(output.orderId) ?? 0),
    })),
  ]
}
