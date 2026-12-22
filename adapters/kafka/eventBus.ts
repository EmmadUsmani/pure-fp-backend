import { ProduceAcks, Producer, stringSerializers } from "@platformatic/kafka"
import type { EventBus, OutboxEvent } from "../../app/relay/index.ts"

export type KafkaEventBusOptions = {
  /** Bootstrap brokers, `host:port` each. */
  readonly brokers: readonly string[]
  readonly clientId?: string
}

export type KafkaEventBus = EventBus & {
  /** Closes the connections. Publishes after `close` reject. */
  close(): Promise<void>
}

/** The topic a service publishes the events of one aggregate type to: `order.events` for `order`. */
export const eventsTopic = (aggregatetype: string): string => `${aggregatetype}.events`

/** The header carrying the event's id, the consumer's deduplication key. */
export const eventIdHeader = "event-id"

/**
 * Publishes outbox events to Kafka: topic `<aggregatetype>.events`, key `aggregateid` (so one aggregate's events
 * stay in order on one partition), the event as JSON, and its id in the `event-id` header. A publish resolves
 * once every in-sync replica has acknowledged it and rejects, after the client's own bounded retries, otherwise:
 * the relay treats that as "not published, retry". The relay awaits each publish before the next, so one
 * aggregate's events cannot overtake each other; a retry after a lost acknowledgement can publish an event twice,
 * which is why a consumer deduplicates on the `event-id` header.
 */
export const kafkaEventBus = ({ brokers, clientId = "pure-fp-backend-relay" }: KafkaEventBusOptions): KafkaEventBus => {
  const producer = new Producer({
    clientId,
    bootstrapBrokers: [...brokers],
    serializers: stringSerializers,
    acks: ProduceAcks.ALL,
    autocreateTopics: true,
  })
  return {
    publish: async (event: OutboxEvent) => {
      await producer.send({
        messages: [
          {
            topic: eventsTopic(event.aggregatetype),
            key: event.aggregateid,
            value: JSON.stringify(event),
            headers: { [eventIdHeader]: event.id },
          },
        ],
      })
    },
    close: () => producer.close(),
  }
}
