import { describe, expect, it } from "vitest"
import { emptySession, stepSession, type Input, type Session, type Task } from "../../../app/live/session.ts"
import { eventAt, o1, order } from "../../core/live/fixtures.ts"

const frame = (message: unknown): Input => ({ tag: "frame", text: JSON.stringify(message) })

const run = (inputs: readonly Input[]): { readonly session: Session; readonly tasks: readonly Task[] } =>
  inputs.reduce<{ readonly session: Session; readonly tasks: readonly Task[] }>(
    ({ session, tasks }, input) => {
      const [next, produced] = stepSession(session, input)
      return { session: next, tasks: [...tasks, ...produced] }
    },
    { session: emptySession, tasks: [] },
  )

const subscribe = frame({ type: "subscribe", orderId: o1 })
const unsubscribe = frame({ type: "unsubscribe", orderId: o1 })

describe("stepSession", () => {
  it("numbers each subscription, and hands the number to the commands that belong to it", () => {
    const { tasks } = run([subscribe, unsubscribe, subscribe])
    expect(tasks.map(({ output, epoch }) => [output.kind, epoch])).toEqual([
      ["subscribeTopic", 1],
      ["loadSnapshot", 1],
      ["unsubscribeTopic", 0],
      ["subscribeTopic", 2],
      ["loadSnapshot", 2],
    ])
  })

  it("drops a snapshot or an event that an earlier subscription was still delivering", () => {
    const { session } = run([subscribe, unsubscribe, subscribe])
    expect(stepSession(session, { tag: "snapshot", epoch: 1, orderId: o1, order, version: 1 })).toEqual([session, []])
    expect(stepSession(session, { tag: "event", epoch: 1, orderId: o1, event: eventAt(2), version: 2 })).toEqual([session, []])
    expect(stepSession(session, { tag: "snapshotFailed", epoch: 1, orderId: o1, failure: { tag: "Unavailable" } })).toEqual([session, []])
  })

  it("takes in what the current subscription delivers", () => {
    const { session } = run([subscribe, unsubscribe, subscribe])
    const [, tasks] = stepSession(session, { tag: "snapshot", epoch: 2, orderId: o1, order, version: 1 })
    expect(tasks.map(({ output }) => output)).toEqual([{ kind: "send", message: { type: "snapshot", orderId: o1, order, version: 1 } }])
  })

  it("forgets the epoch of an order whose snapshot failed, so its late deliveries are dropped", () => {
    const { session } = run([subscribe])
    const [failed, tasks] = stepSession(session, { tag: "snapshotFailed", epoch: 1, orderId: o1, failure: { tag: "OrderNotFound" } })
    expect(tasks.map(({ output }) => output.kind)).toEqual(["unsubscribeTopic", "send"])
    expect(stepSession(failed, { tag: "event", epoch: 1, orderId: o1, event: eventAt(2), version: 2 })).toEqual([failed, []])
  })

  it("answers a frame that is not a message with an error, and leaves the session alone", () => {
    const [session, tasks] = stepSession(emptySession, { tag: "frame", text: "{" })
    expect(session).toEqual(emptySession)
    expect(tasks).toMatchObject([{ output: { kind: "send", message: { type: "error", code: "InvalidMessage" } } }])
  })

  it("passes a failed cancel to the client whatever the subscriptions are", () => {
    const [, tasks] = stepSession(emptySession, { tag: "commandFailed", orderId: o1, failure: { tag: "InvalidTransition" } })
    expect(tasks).toMatchObject([{ output: { kind: "send", message: { type: "error", code: "InvalidTransition", orderId: o1 } } }])
  })
})
