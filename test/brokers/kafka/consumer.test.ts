import { call, defineWorkflow, NewId, ok } from "@pure-fp-backend/framework"
import { Schema } from "effect"
import { afterEach, describe, expect, it } from "vitest"
import { StartCheckout } from "../../../core/checkout/index.ts"
import { checkoutHandlers } from "../../../adapters/runtime/index.ts"
import { instances } from "@pure-fp-backend/framework/workflow-store/db"
import { orders } from "../../../adapters/pg/schema/index.ts"
import { kafkaConsumer, type KafkaConsumer } from "@pure-fp-backend/framework/consumers/kafka"
import { query } from "@pure-fp-backend/framework/db"
import { cartCheckedOut, createCartConsumer, pgBackend, type Backend } from "../../../app/roles/index.ts"
import { combineHandlers, handler } from "@pure-fp-backend/framework/runtime"
import { placeOrder } from "../../../core/orders/index.ts"
import { cartSimulator, randomCart, type CartCheckedOutEvent } from "../../../simulators/cart.ts"
import { useAppDatabase } from "../../pg/app/support.ts"
import { databaseUrl } from "../../pg/app/support.ts"
import { brokers, eventually, groupName, isDrained, readTopic, sendRaw, topicName, useCleanup } from "./support.ts"

useCleanup()
const database = useAppDatabase()

const quiet = () => undefined
const count = (table: typeof orders | typeof instances) => database.transaction(async (tx) => (await tx.rows(query.select().from(table))).length)

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const backend = (): Backend => {
  const created = pgBackend({ databaseUrl })
  cleanups.push(() => created.close())
  return created
}

const running = async (consumer: KafkaConsumer): Promise<KafkaConsumer> => {
  cleanups.push(() => consumer.stop())
  await consumer.start()
  return consumer
}

const simulator = (topic: string) => {
  const created = cartSimulator({ brokers, topic })
  cleanups.push(() => created.close())
  return created
}

const names = (suffix: string) => ({ topic: topicName(suffix), groupId: groupName(suffix), deadLetterTopic: topicName(`${suffix}-dead`) })

describe("the cart consumer", () => {
  it("places one order for a cart event, even when the same message is delivered twice, and commits on a graceful stop", async () => {
    const { topic, groupId, deadLetterTopic } = names("once")
    const cart = simulator(topic)
    const consumer = await running(createCartConsumer(backend(), { brokers, topic, groupId, deadLetterTopic, log: quiet }))

    const event = randomCart()
    const eventId = await cart.publish(event)
    await eventually(async () => ((await count(orders)) === 1 ? true : undefined))
    // The broker delivers it again: the same cart event, the same event id.
    await cart.publish(event, eventId)
    await cart.publish(event, eventId)
    // A different event proves the duplicates were consumed before it was.
    await cart.publish(randomCart())
    await eventually(async () => ((await count(orders)) === 2 ? true : undefined))
    await consumer.stop()

    expect(await count(orders)).toBe(2)
    expect(await count(instances)).toBe(2)
    expect(await isDrained(groupId, topic)).toBe(true)
  })

  it("places one order when a consumer restarts after processing a message but before committing it", async () => {
    const { topic, groupId, deadLetterTopic } = names("restart")
    const cart = simulator(topic)
    const shared = backend()

    // The first consumer's last step fails, so the message is processed (the order is saved) but never committed.
    const failingStart = handler(StartCheckout, async () => {
      throw new Error("the process is going down")
    })
    const crashing = kafkaConsumer({
      brokers,
      groupId,
      topic,
      deadLetterTopic,
      schema: cartCheckedOut.schema,
      workflow: placeOrder,
      toInput: cartCheckedOut.toInput,
      runtime: { handlers: combineHandlers(shared.handlers, checkoutHandlers(shared.workflowStore), failingStart), policies: { [StartCheckout.type]: { maxAttempts: 1 } } },
      maxAttempts: 1000,
      retryBackoffMillis: 20,
      log: quiet,
    })
    await running(crashing)

    await cart.publish(randomCart())
    await eventually(async () => ((await count(orders)) === 1 ? true : undefined))
    await crashing.stop()
    expect(await count(instances)).toBe(0)
    expect(await isDrained(groupId, topic)).toBe(false)

    await running(createCartConsumer(shared, { brokers, topic, groupId, deadLetterTopic, log: quiet }))
    await eventually(async () => (await isDrained(groupId, topic) ? true : undefined))

    expect(await count(orders)).toBe(1)
    expect(await count(instances)).toBe(1)
  })

  it("sets a poison message aside in the dead-letter topic and keeps consuming the messages behind it", async () => {
    const { topic, groupId, deadLetterTopic } = names("poison")
    const cart = simulator(topic)
    await running(createCartConsumer(backend(), { brokers, topic, groupId, deadLetterTopic, log: quiet }))

    // Messages with one key stay in one partition, so the poison message really is ahead of the valid one.
    const key = "cart-poison"
    await sendRaw(topic, { key, value: "{not json", eventId: "poison-0" })
    await cart.publish({ cartId: key, lines: [{ sku: "", quantity: -1, unitPriceCents: 0 }] }, "poison-1")
    await cart.publish({ cartId: key, lines: [{ sku: "sku-a", quantity: 1, unitPriceCents: 100 }] }, "valid-1")
    await eventually(async () => ((await count(orders)) === 1 ? true : undefined))
    await eventually(async () => (await isDrained(groupId, topic) ? true : undefined))

    const dead = await readTopic(deadLetterTopic, 2)
    expect(dead.map(({ headers }) => headers.get("dead-letter-message-id"))).toEqual(["poison-0", "poison-1"])
    expect(dead.map(({ value }) => value)[0]).toBe("{not json")
    expect(dead[1]?.headers.get("event-id")).toBe("poison-1")
    expect(dead[1]?.headers.get("dead-letter-source")).toMatch(new RegExp(`^${topic}:\\d+:\\d+$`))
    expect(JSON.parse(dead[1]?.value ?? "{}")).toMatchObject({ cartId: key })
    expect(await count(orders)).toBe(1)
  })

  it("sets aside a message that keeps failing once its attempts are used up", async () => {
    const { topic, groupId, deadLetterTopic } = names("failing")
    const cart = simulator(topic)
    // No handlers: every step is unavailable, so the message can only be retried and, after its attempts, set aside.
    const unavailable = createCartConsumer({ ...backend(), handlers: {} }, { brokers, topic, groupId, deadLetterTopic, maxAttempts: 3, retryBackoffMillis: 10, log: quiet })
    await running(unavailable)

    await cart.publish(randomCart(), "fails-1")
    await eventually(async () => (await isDrained(groupId, topic) ? true : undefined))
    const [dead] = await readTopic(deadLetterTopic, 1)

    expect(dead?.headers.get("event-id")).toBe("fails-1")
    expect(await count(orders)).toBe(0)
  })

  it("keeps the order of the messages of a key, including across a retry", async () => {
    const topic = topicName("order")
    const groupId = groupName("order")
    const cart = simulator(topic)
    const seen: string[] = []
    let failed = false
    const Event = Schema.Struct({ cartId: Schema.String, seq: Schema.Number })
    const record = defineWorkflow({ name: "test.record" }, function* (input: { readonly cartId: string; readonly seq: number }) {
      yield* call(NewId.make())
      // The first message of the first key fails once; the messages behind it must wait for its retry.
      if (input.cartId === "key-0" && input.seq === 0 && !failed) {
        failed = true
        throw new Error("fails once")
      }
      seen.push(`${input.cartId}:${input.seq}`)
      return ok(undefined)
    })
    await running(
      kafkaConsumer({
        brokers,
        groupId,
        topic,
        schema: Schema.toStandardSchemaV1(Event),
        workflow: record,
        toInput: (message) => message,
        runtime: { handlers: {} },
        retryBackoffMillis: 20,
        log: quiet,
      }),
    )

    const keys = ["key-0", "key-1", "key-2"]
    const sent = keys.flatMap((cartId) => [0, 1, 2, 3, 4].map((seq) => ({ cartId, seq })))
    for (const { cartId, seq } of sent.toSorted((a, b) => a.seq - b.seq)) {
      // Not a CartCheckedOutEvent: the simulator is only a publisher here.
      await cart.publish({ cartId, seq } as unknown as CartCheckedOutEvent)
    }
    await eventually(async () => (seen.length === sent.length ? true : undefined))

    for (const cartId of keys) {
      expect(seen.filter((entry) => entry.startsWith(`${cartId}:`))).toEqual([0, 1, 2, 3, 4].map((seq) => `${cartId}:${seq}`))
    }
  })
})
