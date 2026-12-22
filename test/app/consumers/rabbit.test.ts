import { ConsumerStatus } from "rabbitmq-client"
import { describe, expect, it, vi } from "vitest"
import {
  attemptOf,
  deliveryHandler,
  messageIdOf,
  statusFor,
  type HandleMessage,
  type MessageOutcome,
} from "../../../app/consumers/rabbit.ts"
import { ok } from "../../../core/result.ts"
import { call, defineWorkflow, NewId } from "../../../core/workflow/index.ts"

const body = (value: unknown) => Buffer.from(JSON.stringify(value))

describe("statusFor", () => {
  it.each([
    ["done", 1, ConsumerStatus.ACK],
    ["dead", 1, ConsumerStatus.DROP],
    ["retry", 1, ConsumerStatus.REQUEUE],
    ["retry", 4, ConsumerStatus.REQUEUE],
    ["retry", 5, ConsumerStatus.DROP],
    ["retry", 6, ConsumerStatus.DROP],
    ["done", 5, ConsumerStatus.ACK],
  ] as const)("%s on delivery %i is %s", (outcome, attempt, expected) => {
    expect(statusFor(outcome, attempt, 5)).toBe(expected)
  })

  it("dead-letters on the first delivery when only one attempt is allowed", () => {
    expect(statusFor("retry", 1, 1)).toBe(ConsumerStatus.DROP)
  })
})

describe("attemptOf", () => {
  it("is the first delivery when the queue stamped no count", () => {
    expect(attemptOf({ rawBody: body({}) })).toBe(1)
    expect(attemptOf({ rawBody: body({}), headers: {} })).toBe(1)
  })

  it("counts the delivery after the ones the queue has already counted", () => {
    expect(attemptOf({ rawBody: body({}), headers: { "x-delivery-count": 2 } })).toBe(3)
  })

  it("ignores a count that is not a non-negative integer", () => {
    expect(attemptOf({ rawBody: body({}), headers: { "x-delivery-count": "2" } })).toBe(1)
    expect(attemptOf({ rawBody: body({}), headers: { "x-delivery-count": -1 } })).toBe(1)
  })
})

describe("messageIdOf", () => {
  it("is the AMQP message id", () => {
    expect(messageIdOf({ messageId: "m-1", rawBody: body({ a: 1 }) })).toBe("m-1")
  })

  it("falls back to a hash of the body: stable for one body, different for another", () => {
    const first = messageIdOf({ rawBody: body({ a: 1 }) })
    expect(first).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(messageIdOf({ messageId: "", rawBody: body({ a: 1 }) })).toBe(first)
    expect(messageIdOf({ rawBody: body({ a: 2 }) })).not.toBe(first)
  })
})

describe("deliveryHandler", () => {
  const workflow = defineWorkflow({ name: "test.noop" }, function* (input: number) {
    yield* call(NewId.make())
    return ok(input)
  })
  const schema = {
    "~standard": { version: 1, vendor: "test", validate: (value: unknown) => ({ value: value as number }) },
  } as const

  const handlerFor = (outcome: MessageOutcome | Error, maxAttempts = 3) => {
    const handleMessage = vi.fn<HandleMessage<number, number, unknown>>(async () => {
      if (outcome instanceof Error) throw outcome
      return outcome
    })
    const onError = vi.fn()
    const handle = deliveryHandler({
      schema,
      workflow,
      toInput: (decoded: number) => decoded,
      runtime: { handlers: {} },
      handleMessage,
      maxAttempts,
      onError,
    })
    return { handle, handleMessage, onError }
  }

  it("hands the message id and the parsed body to handleMessage", async () => {
    const { handle, handleMessage } = handlerFor("done")
    await handle({ messageId: "m-1", rawBody: body(7) })
    expect(handleMessage).toHaveBeenCalledOnce()
    expect(handleMessage.mock.calls[0]?.[0]).toMatchObject({ messageId: "m-1", payload: 7, schema, workflow })
  })

  it("acknowledges what is done", async () => {
    expect(await handlerFor("done").handle({ messageId: "m", rawBody: body(1) })).toBe(ConsumerStatus.ACK)
  })

  it("dead-letters what is dead, without requeueing", async () => {
    expect(await handlerFor("dead").handle({ messageId: "m", rawBody: body(1) })).toBe(ConsumerStatus.DROP)
  })

  it("requeues a retry while attempts remain", async () => {
    const { handle, onError } = handlerFor("retry")
    expect(await handle({ messageId: "m", rawBody: body(1) })).toBe(ConsumerStatus.REQUEUE)
    expect(await handle({ messageId: "m", rawBody: body(1), headers: { "x-delivery-count": 1 } })).toBe(ConsumerStatus.REQUEUE)
    expect(onError).not.toHaveBeenCalled()
  })

  it("dead-letters a retry on the last attempt, and says so", async () => {
    const { handle, onError } = handlerFor("retry")
    expect(await handle({ messageId: "m", rawBody: body(1), headers: { "x-delivery-count": 2 } })).toBe(ConsumerStatus.DROP)
    expect(onError).toHaveBeenCalledOnce()
  })

  it("dead-letters a body that is not JSON without calling handleMessage", async () => {
    const { handle, handleMessage, onError } = handlerFor("done")
    expect(await handle({ messageId: "m", rawBody: Buffer.from("{not json") })).toBe(ConsumerStatus.DROP)
    expect(handleMessage).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalledOnce()
  })

  it("treats a handleMessage that throws as a retry", async () => {
    const { handle, onError } = handlerFor(new Error("boom"))
    expect(await handle({ messageId: "m", rawBody: body(1) })).toBe(ConsumerStatus.REQUEUE)
    expect(onError).toHaveBeenCalledOnce()
  })
})
