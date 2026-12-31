import { describe, expect, it } from "vitest"
import {
  onClientMessage,
  onCommandFailed,
  onOrderEvent,
  onSnapshot,
  onSnapshotFailed,
  subscribedOrders,
  emptyConn,
} from "./connection.pure.ts"
import { eventAt, eventVersions, o1, o2, order, play, sent } from "./live.fixtures.ts"

describe("subscribing", () => {
  it("joins the topic first and loads the snapshot second", () => {
    const [conn, outputs] = onClientMessage(emptyConn, { type: "subscribe", orderId: o1 })
    expect(outputs).toEqual([
      { kind: "subscribeTopic", orderId: o1 },
      { kind: "loadSnapshot", orderId: o1 },
    ])
    expect(conn.subscribed.get(o1)).toEqual({ lastSeenVersion: undefined, pending: [] })
  })

  it("does nothing for an order the connection already follows", () => {
    const { conn } = play([{ tag: "subscribe", orderId: o1 }])
    expect(onClientMessage(conn, { type: "subscribe", orderId: o1 })).toEqual([conn, []])
  })

  it("follows several orders independently", () => {
    const { conn, outputs } = play([
      { tag: "subscribe", orderId: o1 },
      { tag: "subscribe", orderId: o2 },
      { tag: "snapshot", orderId: o2, version: 4 },
      { tag: "event", orderId: o1, version: 5 },
      { tag: "event", orderId: o2, version: 5 },
    ])
    expect(subscribedOrders(conn)).toEqual([o1, o2])
    expect(sent(outputs)).toEqual([
      { type: "snapshot", orderId: o2, order, version: 4 },
      { type: "event", orderId: o2, event: eventAt(5), version: 5 },
    ])
  })
})

describe("the snapshot and the events around it", () => {
  it("sends nothing until the snapshot arrives, then the snapshot and the buffered events newer than it", () => {
    const buffered = play([
      { tag: "subscribe", orderId: o1 },
      { tag: "event", orderId: o1, version: 2 },
      { tag: "event", orderId: o1, version: 3 },
      { tag: "event", orderId: o1, version: 4 },
    ])
    expect(sent(buffered.outputs)).toEqual([])

    const [, flushed] = onSnapshot(buffered.conn, o1, order, 3)
    expect(sent(flushed)).toEqual([
      { type: "snapshot", orderId: o1, order, version: 3 },
      { type: "event", orderId: o1, event: eventAt(4), version: 4 },
    ])
  })

  it("drops buffered events the snapshot already contains, repeats and the ones that arrived out of order", () => {
    const { outputs } = play([
      { tag: "subscribe", orderId: o1 },
      { tag: "event", orderId: o1, version: 4 },
      { tag: "event", orderId: o1, version: 2 },
      { tag: "event", orderId: o1, version: 3 },
      { tag: "event", orderId: o1, version: 3 },
      { tag: "snapshot", orderId: o1, version: 2 },
    ])
    expect(eventVersions(sent(outputs))).toEqual([3, 4])
  })

  it("forwards later events only when they are newer than the last one sent", () => {
    const { outputs } = play([
      { tag: "subscribe", orderId: o1 },
      { tag: "snapshot", orderId: o1, version: 2 },
      { tag: "event", orderId: o1, version: 2 },
      { tag: "event", orderId: o1, version: 3 },
      { tag: "event", orderId: o1, version: 3 },
      { tag: "event", orderId: o1, version: 1 },
      { tag: "event", orderId: o1, version: 4 },
    ])
    expect(eventVersions(sent(outputs))).toEqual([3, 4])
  })

  it("ignores a second snapshot, and a snapshot or an event for an order it does not follow", () => {
    const { conn } = play([
      { tag: "subscribe", orderId: o1 },
      { tag: "snapshot", orderId: o1, version: 2 },
    ])
    expect(onSnapshot(conn, o1, order, 9)).toEqual([conn, []])
    expect(onSnapshot(conn, o2, order, 1)).toEqual([conn, []])
    expect(onOrderEvent(conn, o2, eventAt(2), 2)).toEqual([conn, []])
  })
})

describe("leaving and failing", () => {
  it("unsubscribing leaves the topic and forgets the order; unsubscribing from a stranger does nothing", () => {
    const { conn } = play([{ tag: "subscribe", orderId: o1 }])
    const [after, outputs] = onClientMessage(conn, { type: "unsubscribe", orderId: o1 })
    expect(outputs).toEqual([{ kind: "unsubscribeTopic", orderId: o1 }])
    expect(subscribedOrders(after)).toEqual([])
    expect(onClientMessage(after, { type: "unsubscribe", orderId: o1 })).toEqual([after, []])
  })

  it("a late event after unsubscribing is ignored", () => {
    const { conn } = play([{ tag: "subscribe", orderId: o1 }, { tag: "snapshot", orderId: o1, version: 1 }])
    const [after] = onClientMessage(conn, { type: "unsubscribe", orderId: o1 })
    expect(onOrderEvent(after, o1, eventAt(2), 2)).toEqual([after, []])
  })

  it("a cancel is a command for the shell, and works without a subscription", () => {
    expect(onClientMessage(emptyConn, { type: "cancel", orderId: o1, reason: "customer" })).toEqual([
      emptyConn,
      [{ kind: "runCancel", orderId: o1, reason: "customer" }],
    ])
  })

  it("a snapshot that cannot be loaded drops the subscription and tells the client", () => {
    const { conn } = play([{ tag: "subscribe", orderId: o1 }])
    const [after, outputs] = onSnapshotFailed(conn, o1, { tag: "OrderNotFound" })
    expect(subscribedOrders(after)).toEqual([])
    expect(outputs).toEqual([
      { kind: "unsubscribeTopic", orderId: o1 },
      { kind: "send", message: { type: "error", code: "OrderNotFound", message: "The order could not be loaded.", orderId: o1 } },
    ])
  })

  it("a failed command is an error message and changes nothing", () => {
    const { conn } = play([{ tag: "subscribe", orderId: o1 }])
    const [after, outputs] = onCommandFailed(conn, o1, { tag: "InvalidTransition" })
    expect(after).toBe(conn)
    expect(sent(outputs)).toMatchObject([{ type: "error", code: "InvalidTransition", orderId: o1 }])
  })
})
