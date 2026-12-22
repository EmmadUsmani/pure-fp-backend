import { createHash } from "node:crypto"
import { Connection, ConsumerStatus, type AsyncMessage, type Consumer } from "rabbitmq-client"
import { err, ok, type Result } from "../../core/result.ts"
import type { Workflow } from "../../core/workflow/index.ts"
import type { StandardSchemaV1 } from "../http/index.ts"
import type { Handlers } from "../runtime/handler.ts"
import type { RetryPolicies } from "../runtime/policy.ts"

export type MessageOutcome = "done" | "retry" | "dead"

export type HandleMessageArgs<Decoded, I, O> = {
  readonly messageId: string
  readonly payload: unknown
  readonly schema: StandardSchemaV1<unknown, Decoded>
  readonly workflow: Workflow<I, O>
  readonly toInput: (decoded: Decoded) => I
  readonly runtime: { readonly handlers: Handlers; readonly policies?: RetryPolicies }
}

/**
 * Validates the payload, runs the workflow once per message id and says what to do with the message.
 * Injected, so this file knows nothing about the inbox or the runtime beyond this contract.
 */
export type HandleMessage<Decoded, I, O> = (args: HandleMessageArgs<Decoded, I, O>) => Promise<MessageOutcome>

export type RabbitConsumerOptions<Decoded, I, O> = {
  readonly url: string
  /** Owned by the producer: it must already exist, and we never declare or change it. */
  readonly exchange: string
  /** Owned by us: declared durable (a quorum queue) with a dead-letter exchange, and bound to `exchange`. */
  readonly queue: string
  readonly routingKey: string
  readonly schema: StandardSchemaV1<unknown, Decoded>
  readonly workflow: Workflow<I, O>
  readonly toInput: (decoded: Decoded) => I
  readonly runtime: HandleMessageArgs<Decoded, I, O>["runtime"]
  readonly handleMessage: HandleMessage<Decoded, I, O>
  /** Deliveries before a message that keeps asking to be retried is dead-lettered. Default 5. */
  readonly maxAttempts?: number
  /** Owned by us, a fanout exchange with one queue, `<queue>.dead`. Default `<queue>.dlx`. */
  readonly deadLetterExchange?: string
  /** Connection, channel and handler failures. Default: `console.error`. */
  readonly onError?: (error: unknown) => void
}

export type RabbitConsumer = {
  /** Declares our topology, then resolves once the consumer is receiving. Rejects if setup fails. */
  start(): Promise<void>
  /** Stops receiving, waits for the messages being handled to settle, then closes the connection. */
  stop(): Promise<void>
}

const defaultMaxAttempts = 5
/** Messages in flight per consumer: the broker sends no more than this before we ack, and we handle them concurrently. */
const prefetchCount = 10

type Delivery = Pick<AsyncMessage, "headers" | "messageId" | "rawBody">

/**
 * The AMQP `messageId` is the message's identity. Without one we fall back to a hash of the body, which
 * treats two different messages with identical bodies as the same one: a producer that repeats a body on
 * purpose must set a `messageId`.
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
 * so it would never reach the limit.
 */
export const statusFor = (outcome: MessageOutcome, attempt: number, maxAttempts: number): ConsumerStatus => {
  switch (outcome) {
    case "done":
      return ConsumerStatus.ACK
    case "dead":
      return ConsumerStatus.DROP
    case "retry":
      return attempt >= maxAttempts ? ConsumerStatus.DROP : ConsumerStatus.REQUEUE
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
  <Decoded, I, O>(
    options: Pick<RabbitConsumerOptions<Decoded, I, O>, "schema" | "workflow" | "toInput" | "runtime" | "handleMessage"> & {
      readonly maxAttempts: number
      readonly onError: (error: unknown) => void
    },
  ) =>
  async (delivery: Delivery): Promise<ConsumerStatus> => {
    const messageId = messageIdOf(delivery)
    const payload = parseJson(delivery.rawBody)
    if (!payload.ok) {
      options.onError(new Error(`message ${messageId} is not JSON; dead-lettering it`, { cause: payload.error }))
      return ConsumerStatus.DROP
    }
    const outcome = await options
      .handleMessage({
        messageId,
        payload: payload.value,
        schema: options.schema,
        workflow: options.workflow,
        toInput: options.toInput,
        runtime: options.runtime,
      })
      .catch((thrown: unknown): MessageOutcome => {
        options.onError(new Error(`handling message ${messageId} failed; retrying`, { cause: thrown }))
        return "retry"
      })
    const attempt = attemptOf(delivery)
    const status = statusFor(outcome, attempt, options.maxAttempts)
    if (outcome === "retry" && status === ConsumerStatus.DROP) {
      options.onError(new Error(`message ${messageId} failed ${attempt} times; dead-lettering it`))
    }
    return status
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
 * Consumes a producer-owned exchange through a queue of our own. A message is acknowledged once it has
 * been handled (`done`), dead-lettered when it can never succeed (`dead`, or not JSON) or has used up
 * its attempts (`retry`), and otherwise put back on the queue (`retry`). Deliveries are at least once; the
 * message id keeps the effect once.
 */
export const rabbitConsumer = <Decoded, I, O>(options: RabbitConsumerOptions<Decoded, I, O>): RabbitConsumer => {
  const { url, exchange, queue, routingKey } = options
  const deadLetterExchange = options.deadLetterExchange ?? `${queue}.dlx`
  const onError = options.onError ?? ((error: unknown) => console.error("[rabbit]", error))
  const handle = deliveryHandler({ ...options, maxAttempts: options.maxAttempts ?? defaultMaxAttempts, onError })

  const state: { running: Running | undefined } = { running: undefined }

  const open = async (): Promise<Running> => {
    const connection = new Connection(url)
    connection.on("error", onError)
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
    consumer.on("error", onError)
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
