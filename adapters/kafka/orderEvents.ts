import { randomUUID } from "node:crypto"
import { Consumer, stringDeserializers, type MessagesStream } from "@platformatic/kafka"
import type { OrderEventSource, VersionedOrderEvent } from "../../app/live/orderEventSource.ts"
import { OrderId } from "../../core/brand.ts"
import type { OrderEvent } from "../../core/orders/index.ts"
import { eventsTopic } from "@pure-fp-backend/framework/event-bus/kafka"

export type KafkaOrderEventsOptions = {
  /** Bootstrap brokers, `host:port` each. */
  readonly brokers: readonly string[]
  /** Default `order.events`, the topic the relay publishes the order outbox to. */
  readonly topic?: string
  /**
   * Every process needs every event, so each one reads in a consumer group of its own: a shared group would give
   * each event to one process only. Default `live-<random>`.
   */
  readonly groupId?: string
  readonly clientId?: string
  /** Where failures are reported. Default `console.log`. */
  readonly log?: (message: string) => void
}

/** The payload key the outbox writer stamps with the order's version once the event is applied (the framework's `outbox/outboxWriter.ts`). */
const aggregateVersionKey = "aggregateVersion"

const orderEventTypes: readonly string[] = ["OrderPlaced", "OrderReserved", "OrderPaid", "OrderShipped", "OrderCancelled"] satisfies readonly OrderEvent["type"][]

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown
  } catch {
    return undefined
  }
}

const reconnectMillis = 1000

/**
 * What a message of `order.events` says: `{ aggregateid, payload }` of the outbox row, where the payload is the
 * order event with its `aggregateVersion`. Undefined for anything else, which the source skips.
 */
export const decodeOrderEvent = (text: string): VersionedOrderEvent | undefined => {
  const row = parseJson(text)
  if (!isRecord(row) || !isRecord(row["payload"]) || typeof row["aggregateid"] !== "string") return undefined
  const { [aggregateVersionKey]: version, ...event } = row["payload"]
  const orderId = OrderId(row["aggregateid"])
  if (!orderId.ok || typeof event["type"] !== "string" || !orderEventTypes.includes(event["type"])) return undefined
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) return undefined
  return { orderId: orderId.value, event: event as OrderEvent, version }
}

/**
 * The live hub's order events, read from Kafka: a consumer group per process that starts at the latest offset, so
 * it reports changes from the moment `listen` resolves and replays no history. The messages are the relay's
 * (`aggregateid` is the order, the payload the event with its version), keyed by order id, so one order's events
 * arrive in version order; the relay publishes at-least-once, and the hub's connections drop repeats.
 *
 * `listen` resolves once the group has joined, or once the first attempt failed: the application keeps serving
 * snapshots while Kafka is down, and the consumer keeps reconnecting. Events published while it is disconnected are
 * lost to the sockets watching, which the protocol does not detect (see `docs/live.md`).
 */
export const kafkaOrderEvents = ({
  brokers,
  topic = eventsTopic("order"),
  groupId = `live-${randomUUID()}`,
  clientId = `pure-fp-backend-${groupId}`,
  log = console.log,
}: KafkaOrderEventsOptions): OrderEventSource => ({
  listen: async (onEvent) => {
    const stopping = new AbortController()
    let stream: MessagesStream<string, string, string, string> | undefined

    const consumeOnce = async (joined: () => void): Promise<void> => {
      const consumer = new Consumer({ clientId, groupId, bootstrapBrokers: [...brokers], deserializers: stringDeserializers, autocreateTopics: true })
      try {
        stream = await consumer.consume({ topics: [topic], mode: "latest", autocommit: false })
        joined()
        if (stopping.signal.aborted) await stream.close()
        for await (const message of stream) {
          const event = decodeOrderEvent(message.value ?? "")
          if (event === undefined) log(`live events: skipped an unreadable message at ${message.topic}:${message.partition}:${message.offset}`)
          else onEvent(event)
        }
      } finally {
        stream = undefined
        await consumer.close(true).catch(() => undefined)
      }
    }

    const pause = (): Promise<void> =>
      new Promise((resolve) => {
        const timer = setTimeout(resolve, reconnectMillis)
        stopping.signal.addEventListener(
          "abort",
          () => {
            clearTimeout(timer)
            resolve()
          },
          { once: true },
        )
      })

    const supervise = async (joined: () => void): Promise<void> => {
      while (!stopping.signal.aborted) {
        try {
          await consumeOnce(joined)
        } catch (thrown) {
          if (stopping.signal.aborted) break
          log(`live events: the consumer of ${topic} failed, reconnecting: ${thrown instanceof Error ? thrown.message : String(thrown)}`)
        }
        joined()
        await pause()
      }
    }

    const { promise: started, resolve: joined } = Promise.withResolvers<void>()
    const running = supervise(joined).finally(joined)
    await started
    return {
      close: async () => {
        stopping.abort()
        await stream?.close()
        await running
      },
    }
  },
})
