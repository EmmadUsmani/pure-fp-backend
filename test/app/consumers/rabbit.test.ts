import { ConsumerStatus } from "rabbitmq-client"
import { describe, expect, it } from "vitest"
import { attemptOf, deliveryHandler, messageIdOf, statusFor } from "../../../app/consumers/rabbit.ts"
import { handler } from "../../../app/runtime/index.ts"
import { ok } from "../../../core/result.ts"
import { call, defineRequest, defineWorkflow } from "../../../core/workflow/index.ts"

const body = (value: unknown) => Buffer.from(JSON.stringify(value))

describe("statusFor", () => {
  it.each([
    ["done", ConsumerStatus.ACK],
    ["retry", ConsumerStatus.REQUEUE],
    ["dead", ConsumerStatus.DROP],
  ] as const)("%s is %s", (outcome, expected) => {
    expect(statusFor(outcome)).toBe(expected)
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
  const Probe = defineRequest<{ readonly n: number }, never, number>()("test/Probe")
  const workflow = defineWorkflow({ name: "test.probe" }, function* (input: number) {
    return yield* call(Probe.make({ n: input }))
  })
  const schema = {
    "~standard": {
      version: 1,
      vendor: "test",
      validate: (value: unknown) => (typeof value === "number" ? { value } : { issues: [{ message: "not a number" }] }),
    },
  } as const

  const setup = ({ available = true, maxAttempts = 3 } = {}) => {
    const seen: string[] = []
    const logged: string[] = []
    const probe = handler(Probe, async ({ n }, { workflowId }) => {
      seen.push(workflowId)
      if (!available) throw new Error("down")
      return ok(n)
    })
    const handle = deliveryHandler({
      schema,
      workflow,
      toInput: (decoded: number) => decoded,
      runtime: { handlers: probe, policies: { [Probe.type]: { maxAttempts: 1 } } },
      maxAttempts,
      log: (line) => logged.push(line),
    })
    return { handle, seen, logged }
  }

  it("runs the workflow as the message's inbox key and acknowledges it", async () => {
    const { handle, seen } = setup()
    expect(await handle({ messageId: "m-1", rawBody: body(7) })).toBe(ConsumerStatus.ACK)
    expect(seen).toEqual(["msg:m-1"])
  })

  it("dead-letters a payload the schema rejects, without running the workflow", async () => {
    const { handle, seen, logged } = setup()
    expect(await handle({ messageId: "m-1", rawBody: body("seven") })).toBe(ConsumerStatus.DROP)
    expect(seen).toEqual([])
    expect(logged).toHaveLength(1)
  })

  it("dead-letters a body that is not JSON, without running the workflow", async () => {
    const { handle, seen, logged } = setup()
    expect(await handle({ messageId: "m-1", rawBody: Buffer.from("{not json") })).toBe(ConsumerStatus.DROP)
    expect(seen).toEqual([])
    expect(logged).toHaveLength(1)
  })

  it("requeues a message the workflow could not process while attempts remain", async () => {
    const { handle } = setup({ available: false })
    expect(await handle({ messageId: "m-1", rawBody: body(1) })).toBe(ConsumerStatus.REQUEUE)
    expect(await handle({ messageId: "m-1", rawBody: body(1), headers: { "x-delivery-count": 1 } })).toBe(ConsumerStatus.REQUEUE)
  })

  it("dead-letters it on the last attempt, which the queue's delivery count tells it", async () => {
    const { handle, logged } = setup({ available: false })
    expect(await handle({ messageId: "m-1", rawBody: body(1), headers: { "x-delivery-count": 2 } })).toBe(ConsumerStatus.DROP)
    expect(logged.join("\n")).toContain("giving up")
  })
})
