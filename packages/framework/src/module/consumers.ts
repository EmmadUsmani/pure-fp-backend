import type { Result, Workflow } from "../core/index.pure.ts"
import type { StandardSchemaV1 } from "../http/index.ts"

/*
 * A definition says what to consume and what to run; it holds no connection settings. Definitions of different
 * message types share one list, so the message and input types are erased in the union. Build them with
 * `kafkaConsumerDefinition` and `rabbitConsumerDefinition`, which check that `schema`, `toInput` and `workflow`
 * agree before erasing.
 */

// `any`, not `unknown`: the consumer role hands these fields to `kafkaConsumer` / `rabbitConsumer`, whose generic
// parameters an `unknown` message or a `never` input could not satisfy without a cast.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Erased = any

/** A Kafka topic the module consumes; the fields are those of `kafkaConsumer` in `/consumers/kafka`. */
export type KafkaConsumerDefinition = {
  readonly kind: "kafka"
  readonly topic: string
  /** The consumer group: every process with the same id shares the topic's partitions. */
  readonly groupId: string
  readonly schema: StandardSchemaV1<unknown, Erased>
  readonly workflow: Workflow<Erased, Result<unknown, unknown>>
  readonly toInput: (message: Erased) => unknown
  /** Where set-aside messages go. The consumer's default is `<topic>.dead-letter`. */
  readonly deadLetterTopic?: string
}

/** A RabbitMQ binding the module consumes; the fields are those of `rabbitConsumer` in `/consumers/rabbit`. */
export type RabbitConsumerDefinition = {
  readonly kind: "rabbit"
  /** Owned by the producer. */
  readonly exchange: string
  /** Owned by the module. */
  readonly queue: string
  readonly routingKey: string
  readonly schema: StandardSchemaV1<unknown, Erased>
  readonly workflow: Workflow<Erased, Result<unknown, unknown>>
  readonly toInput: (message: Erased) => unknown
  /** Where set-aside messages go. The consumer's default is `<queue>.dlx`. */
  readonly deadLetterExchange?: string
}

/** A message stream the module consumes; started by the app's consumer role with connection settings. */
export type ConsumerDefinition = KafkaConsumerDefinition | RabbitConsumerDefinition

/** What ties a consumer's three parts together: the schema yields `Message`, `toInput` turns it into the workflow's `Input`. */
type Pipeline<Message, Input, Output> = {
  readonly schema: StandardSchemaV1<unknown, Message>
  readonly workflow: Workflow<Input, Output>
  readonly toInput: (message: NoInfer<Message>) => NoInfer<Input>
}

/** A type-checked `KafkaConsumerDefinition`. */
export const kafkaConsumerDefinition = <Message, Input, Output extends Result<unknown, unknown>>(
  definition: Omit<KafkaConsumerDefinition, "kind" | "schema" | "workflow" | "toInput"> & Pipeline<Message, Input, Output>,
): KafkaConsumerDefinition => ({ kind: "kafka", ...definition })

/** A type-checked `RabbitConsumerDefinition`. */
export const rabbitConsumerDefinition = <Message, Input, Output extends Result<unknown, unknown>>(
  definition: Omit<RabbitConsumerDefinition, "kind" | "schema" | "workflow" | "toInput"> & Pipeline<Message, Input, Output>,
): RabbitConsumerDefinition => ({ kind: "rabbit", ...definition })
