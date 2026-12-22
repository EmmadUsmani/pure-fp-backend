import { Consumer, ProduceAcks, Producer, stringDeserializers, stringSerializers, type Message, type MessagesStream } from "@platformatic/kafka"
import { eventIdHeader } from "../../adapters/kafka/index.ts"
import type { Result } from "../../core/result.ts"
import type { Workflow } from "../../core/workflow/index.ts"
import type { StandardSchemaV1 } from "../http/index.ts"
import type { RuntimeOptions } from "../runtime/index.ts"
import { defaultMaxAttempts, handleMessage, type MessageOutcome } from "./consume.ts"

export type KafkaConsumerOptions<Message, Input, Output extends Result<unknown, unknown>> = {
  /** Bootstrap brokers, `host:port` each. */
  readonly brokers: readonly string[]
  /** The consumer group: every process with the same id shares the topic's partitions. */
  readonly groupId: string
  readonly topic: string
  readonly schema: StandardSchemaV1<unknown, Message>
  readonly workflow: Workflow<Input, Output>
  readonly toInput: (message: Message) => Input
  readonly runtime: Omit<RuntimeOptions, "workflowId">
  /** Delivery attempts before a failing message is set aside. Default 5. */
  readonly maxAttempts?: number
  /** Where set-aside messages go, unchanged, with headers saying where they came from. Default `<topic>.dead-letter`. */
  readonly deadLetterTopic?: string
  readonly clientId?: string
  /** The wait before the first retry; it doubles for each further one, up to 10 seconds. Default 500. */
  readonly retryBackoffMillis?: number
  /** Messages handled at once. Messages of one partition are always handled in order. Default 1. */
  readonly concurrency?: number
  /** Where progress and failures are reported. Default `console.log`. */
  readonly log?: (message: string) => void
}

export type KafkaConsumer = {
  /** Joins the group and starts handling messages in the background; resolves once the group is joined (or `stop` was called). */
  start(): Promise<void>
  /** Stops after the messages being handled, commits the offsets of those that finished, and leaves the group. */
  stop(): Promise<void>
}

/** Thrown inside a handler to abandon the message it is retrying: it stays uncommitted and is delivered again. */
class Stopping extends Error {}

const maxBackoffMillis = 10_000
const reconnectMillis = 1000

const sleep = (millis: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) return resolve()
    const finish = () => {
      clearTimeout(timer)
      signal.removeEventListener("abort", finish)
      resolve()
    }
    const timer = setTimeout(finish, millis)
    signal.addEventListener("abort", finish)
  })

const parseJson = (text: string | undefined): Result<string, unknown> => {
  if (text === undefined) return { ok: false, error: "the message has no value" }
  try {
    return { ok: true, value: JSON.parse(text) as unknown }
  } catch (thrown) {
    return { ok: false, error: thrown instanceof Error ? thrown.message : String(thrown) }
  }
}

/**
 * Consumes one topic as a consumer group and runs each message as a workflow through `handleMessage`.
 *
 * - The message id is the `event-id` header, falling back to `topic:partition:offset`; it is the inbox key.
 * - An offset is committed only once its message is `done`, or `dead` and published to the dead-letter topic.
 *   A message that must be `retry`d is handled again, after a backoff, before the messages behind it, so a
 *   partition's order is kept; nothing is committed for it meanwhile. A crash before the commit delivers it
 *   again, and the inbox makes that harmless.
 * - A dead-letter publish that fails stops the stream without committing; the consumer reconnects and tries again.
 * - A new group starts from the beginning of the topic.
 */
export const kafkaConsumer = <Payload, Input, Output extends Result<unknown, unknown>>({
  brokers,
  groupId,
  topic,
  schema,
  workflow,
  toInput,
  runtime,
  maxAttempts = defaultMaxAttempts,
  deadLetterTopic = `${topic}.dead-letter`,
  clientId = `pure-fp-backend-${groupId}`,
  retryBackoffMillis = 500,
  concurrency = 1,
  log = console.log,
}: KafkaConsumerOptions<Payload, Input, Output>): KafkaConsumer => {
  const stopping = new AbortController()
  const bootstrapBrokers = [...brokers]
  const producer = new Producer({ clientId: `${clientId}-dead-letter`, bootstrapBrokers, serializers: stringSerializers, acks: ProduceAcks.ALL, autocreateTopics: true })

  const deadLetter = async (message: Message<string, string, string, string>, messageId: string): Promise<void> => {
    await producer.send({
      messages: [
        {
          topic: deadLetterTopic,
          ...(message.key === undefined ? {} : { key: message.key }),
          value: message.value ?? "",
          headers: {
            ...Object.fromEntries(message.headers),
            "dead-letter-source": `${message.topic}:${message.partition}:${message.offset}`,
            "dead-letter-message-id": messageId,
          },
        },
      ],
    })
  }

  const outcomeOf = async (message: Message<string, string, string, string>, messageId: string, attempt: number): Promise<MessageOutcome> => {
    const payload = parseJson(message.value)
    if (!payload.ok) {
      log(`message ${messageId} is not JSON: ${payload.error}`)
      return "dead"
    }
    return handleMessage({ messageId, payload: payload.value, schema, workflow, toInput, runtime, attempt, maxAttempts, log })
  }

  /** Handles one message to its end: returning commits it, throwing leaves it uncommitted. */
  const handle = async (message: Message<string, string, string, string>): Promise<void> => {
    const messageId = message.headers.get(eventIdHeader) ?? `${message.topic}:${message.partition}:${message.offset}`
    for (let attempt = 1; ; attempt += 1) {
      const outcome = await outcomeOf(message, messageId, attempt)
      if (outcome === "done") return
      if (outcome === "dead") return deadLetter(message, messageId)
      await sleep(Math.min(retryBackoffMillis * 2 ** (attempt - 1), maxBackoffMillis), stopping.signal)
      if (stopping.signal.aborted) throw new Stopping()
    }
  }

  let stream: MessagesStream<string, string, string, string> | undefined

  /** One connection's worth of consuming; returns when the stream ends and rejects when it fails. */
  const consumeOnce = async (joined: () => void): Promise<void> => {
    const consumer = new Consumer({ clientId, groupId, bootstrapBrokers, deserializers: stringDeserializers, autocreateTopics: true })
    try {
      stream = await consumer.consume({ topics: [topic], mode: "committed", fallbackMode: "earliest", autocommit: false })
      joined()
      if (stopping.signal.aborted) await stream.close()
      await stream.process(handle, { ordering: "partition", concurrency })
    } finally {
      stream = undefined
      await consumer.close(true).catch(() => undefined)
    }
  }

  const supervise = async (joined: () => void): Promise<void> => {
    while (!stopping.signal.aborted) {
      try {
        await consumeOnce(joined)
      } catch (thrown) {
        if (stopping.signal.aborted) break
        log(`consumer of ${topic} failed, reconnecting: ${thrown instanceof Error ? thrown.message : String(thrown)}`)
      }
      await sleep(reconnectMillis, stopping.signal)
    }
  }

  let running: Promise<void> | undefined

  return {
    start: async () => {
      if (running !== undefined) return
      const { promise: joined, resolve } = Promise.withResolvers<void>()
      running = supervise(resolve).finally(resolve)
      await joined
    },
    stop: async () => {
      stopping.abort()
      await stream?.close()
      await running
      await producer.close(true)
    },
  }
}
