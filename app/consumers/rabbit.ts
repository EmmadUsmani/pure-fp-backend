import { createHash } from "node:crypto"
import { Connection, ConsumerStatus, type AsyncMessage, type Consumer } from "rabbitmq-client"
import { err, ok, type Result } from "../../core/result.ts"
import type { Workflow } from "../../core/workflow/index.ts"
import type { StandardSchemaV1 } from "../http/index.ts"
import type { RuntimeOptions } from "../runtime/index.ts"
import { defaultMaxAttempts, handleMessage, type MessageOutcome } from "./consume.ts"

export type RabbitConsumerOptions<Message, Input, Output extends Result<unknown, unknown>> = {
  readonly url: string
  /** Owned by the producer: it must already exist, and we never declare or change it. */
  readonly exchange: string
  /** Owned by us: declared durable (a quorum queue) with a dead-letter exchange, and bound to `exchange`. */
  readonly queue: string
  readonly routingKey: string
  readonly schema: StandardSchemaV1<unknown, Message>
  readonly workflow: Workflow<Input, Output>
  readonly toInput: (message: Message) => Input
  readonly runtime: Omit<RuntimeOptions, "workflowId">
  /** Deliveries before a message that keeps failing is set aside. Default 5. */
  readonly maxAttempts?: number
  /** Owned by us, a fanout exchange with one queue, `<queue>.dead`. Default `<queue>.dlx`. */
  readonly deadLetterExchange?: string
  /** Where progress and failures are reported. Default `console.log`. */
  readonly log?: (message: string) => void
}

export type RabbitConsumer = {
  /** Declares our topology, then resolves once the consumer is receiving. Rejects if setup fails, for example because the producer's exchange does not exist yet. */
  start(): Promise<void>
  /** Stops receiving, waits for the messages being handled to settle, then closes the connection. */
  stop(): Promise<void>
}

/** Messages in flight per consumer: the broker sends no more than this before we ack, and we handle them concurrently. */
const prefetchCount = 10

type Delivery = Pick<AsyncMessage, "headers" | "messageId" | "rawBody">

const describe = (thrown: unknown): string => (thrown instanceof Error ? thrown.message : String(thrown))

/**
 * The AMQP `messageId` is the message's identity, and so the inbox key. Without one we fall back to a hash of
 * the body, which treats two different messages with identical bodies as the same one: a producer that repeats
 * a body on purpose must set a `messageId`.
 */
export const messageIdOf = ({ messageId, rawBody }: Delivery): string =>
  messageId !== undefined && messageId !== "" ? messageId : `sha256:${createHash("sha256").update(rawBody).digest("hex")}`

/**
 * Which delivery of the message this is, counting from 1. A quorum queue stamps `x-delivery-count` on each
 * message it hands out again after a requeue, so the count survives restarts and is shared by every consumer
 * of the queue; the first delivery has no header.
 */
export const attemptOf = ({ headers }: Delivery): number => {
  const count: unknown = headers?.["x-delivery-count"]
  return (typeof count === "number" && Number.isSafeInteger(count) && count >= 0 ? count : 0) + 1
}

/**
 * `REQUEUE` (basic.reject with requeue) is what increments `x-delivery-count`; `NACK` with requeue does not,
 * so it would never count an attempt. `handleMessage` decides when the attempts are used up and answers `dead`.
 */
export const statusFor = (outcome: MessageOutcome): ConsumerStatus => {
  switch (outcome) {
    case "done":
      return ConsumerStatus.ACK
    case "dead":
      return ConsumerStatus.DROP
    case "retry":
      return ConsumerStatus.REQUEUE
  }
}

const parseJson = (rawBody: Buffer): Result<unknown, unknown> => {
  try {
    return ok(JSON.parse(rawBody.toString("utf8")))
  } catch (thrown) {
    return err(thrown)
  }
}

/** The per-delivery decision, separate from the connection so it can be exercised without a broker. */
export const deliveryHandler =
  <Message, Input, Output extends Result<unknown, unknown>>({
    schema,
    workflow,
    toInput,
    runtime,
    maxAttempts = defaultMaxAttempts,
    log = console.log,
  }: Pick<RabbitConsumerOptions<Message, Input, Output>, "schema" | "workflow" | "toInput" | "runtime" | "maxAttempts" | "log">) =>
  async (delivery: Delivery): Promise<ConsumerStatus> => {
    const messageId = messageIdOf(delivery)
    const payload = parseJson(delivery.rawBody)
    if (!payload.ok) {
      log(`message ${messageId} is not JSON: ${describe(payload.error)}`)
      return ConsumerStatus.DROP
    }
    const outcome = await handleMessage({
      messageId,
      payload: payload.value,
      schema,
      workflow,
      toInput,
      runtime,
      attempt: attemptOf(delivery),
      maxAttempts,
      log,
    })
    return statusFor(outcome)
  }

const queueTypeArguments = { "x-queue-type": "quorum" } as const

/**
 * Declares what we own, and checks that what the producer owns is there.
 * The producer's exchange is only declared passively: that asks the broker whether it exists and fails if
 * not, but never creates it or compares its settings, so we cannot clash with the producer's own declaration.
 */
const declareOwnedTopology = async (
  connection: Connection,
  { exchange, deadLetterExchange, deadQueue }: { exchange: string; deadLetterExchange: string; deadQueue: string },
): Promise<void> => {
  const channel = await connection.acquire()
  try {
    await channel.exchangeDeclare({ exchange, passive: true })
    await channel.exchangeDeclare({ exchange: deadLetterExchange, type: "fanout", durable: true })
    await channel.queueDeclare({ queue: deadQueue, durable: true, arguments: queueTypeArguments })
    await channel.queueBind({ queue: deadQueue, exchange: deadLetterExchange })
  } finally {
    await channel.close()
  }
}

const whenReady = (consumer: Consumer): Promise<void> =>
  new Promise((resolve, reject) => {
    consumer.once("ready", () => {
      consumer.off("error", reject)
      resolve()
    })
    consumer.once("error", reject)
  })

type Running = { readonly connection: Connection; readonly consumer: Consumer }

const closeRunning = async ({ connection, consumer }: Running): Promise<void> => {
  await consumer.close()
  await connection.close()
}

/**
 * Consumes a producer-owned exchange through a queue of our own and runs each message as a workflow through
 * `handleMessage`.
 *
 * - The message id is the AMQP `messageId`; it is the inbox key (see `handleMessage`).
 * - `done` acknowledges the message. `retry` puts it back on the queue. `dead` dead-lettered it: it goes to our
 *   dead-letter exchange and queue. A body that is not JSON is dead without asking `handleMessage`.
 * - The attempt number comes from the queue's `x-delivery-count`, so a crash or restart does not reset it.
 * - Delivery is at least once; the inbox makes a repeat harmless.
 */
export const rabbitConsumer = <Message, Input, Output extends Result<unknown, unknown>>(
  options: RabbitConsumerOptions<Message, Input, Output>,
): RabbitConsumer => {
  const { url, exchange, queue, routingKey, log = console.log } = options
  const deadLetterExchange = options.deadLetterExchange ?? `${queue}.dlx`
  const handle = deliveryHandler(options)

  const state: { running: Running | undefined } = { running: undefined }

  const open = async (): Promise<Running> => {
    const connection = new Connection(url)
    connection.on("error", (thrown: unknown) => log(`RabbitMQ connection error: ${describe(thrown)}`))
    try {
      await declareOwnedTopology(connection, { exchange, deadLetterExchange, deadQueue: `${queue}.dead` })
    } catch (thrown) {
      await connection.close()
      throw thrown
    }
    const consumer = connection.createConsumer(
      {
        queue,
        queueOptions: { durable: true, arguments: { ...queueTypeArguments, "x-dead-letter-exchange": deadLetterExchange } },
        queueBindings: [{ queue, exchange, routingKey }],
        qos: { prefetchCount },
        concurrency: prefetchCount,
        requeue: false,
      },
      handle,
    )
    consumer.on("error", (thrown: unknown) => log(`consumer of ${queue} failed: ${describe(thrown)}`))
    try {
      await whenReady(consumer)
    } catch (thrown) {
      await closeRunning({ connection, consumer })
      throw thrown
    }
    return { connection, consumer }
  }

  return {
    start: async () => {
      state.running ??= await open()
    },
    stop: async () => {
      const { running } = state
      state.running = undefined
      if (running !== undefined) await closeRunning(running)
    },
  }
}

const maxBackoffMillis = 10_000

/**
 * Wraps `consumer` so a failing `start` is retried instead of surfaced: it logs, waits (500 ms by default,
 * doubling up to 10 seconds) and tries again, until `stop`. Use it where the process must not give up because
 * the producer's exchange is not there yet or the broker is unreachable.
 *
 * `start` resolves once the first attempt has finished, whether it succeeded or not; later attempts run in the background.
 */
export const startWhenPossible = (
  consumer: RabbitConsumer,
  { retryBackoffMillis = 500, log = console.log }: { readonly retryBackoffMillis?: number; readonly log?: (message: string) => void } = {},
): RabbitConsumer => {
  const stopping = new AbortController()
  const wait = (millis: number): Promise<void> =>
    new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer)
        resolve()
      }
      const timer = setTimeout(done, millis)
      stopping.signal.addEventListener("abort", done, { once: true })
    })

  const attempt = async (backoffMillis: number): Promise<boolean> => {
    try {
      await consumer.start()
      return true
    } catch (thrown) {
      log(`could not start the consumer, trying again in ${backoffMillis} ms: ${describe(thrown)}`)
      return false
    }
  }

  const retry = async (backoffMillis: number): Promise<void> => {
    await wait(backoffMillis)
    if (stopping.signal.aborted) return
    if (!(await attempt(backoffMillis))) await retry(Math.min(backoffMillis * 2, maxBackoffMillis))
  }

  const state: { starting: Promise<void> | undefined; retrying: Promise<void> | undefined } = { starting: undefined, retrying: undefined }
  return {
    start: () => {
      state.starting ??= attempt(retryBackoffMillis).then((started) => {
        if (!started) state.retrying = retry(retryBackoffMillis)
      })
      return state.starting
    },
    stop: async () => {
      stopping.abort()
      await state.starting
      await state.retrying
      await consumer.stop()
    },
  }
}
