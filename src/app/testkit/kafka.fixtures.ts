import { randomUUID } from "node:crypto"
import { Admin, Consumer, Producer, stringDeserializers, stringSerializers } from "@platformatic/kafka"
import { afterAll } from "vitest"
import { parseBrokers } from "@pure-fp-backend/framework/event-bus/kafka"

export const brokers = parseBrokers(process.env.KAFKA_BROKERS ?? "localhost:59092")

/** Every name a run creates starts with this, so runs against one broker never see each other's topics or groups. */
export const runId = `t${randomUUID().slice(0, 8)}`

const topics = new Set<string>()
const groups = new Set<string>()

/** Remembers a topic the run creates, so `afterAll` deletes it. */
export const trackTopic = (name: string): string => {
  topics.add(name)
  return name
}

/** A topic name unique to this run, remembered so `afterAll` can delete it. */
export const topicName = (suffix: string): string => trackTopic(`${runId}-${suffix}`)

/** A consumer group id unique to this run, remembered so `afterAll` can delete it. */
export const groupName = (suffix: string): string => {
  const name = `${runId}-${suffix}`
  groups.add(name)
  return name
}

/** Deletes what the run created; the broker keeps nothing of it. A name that was never created is skipped. */
export const useCleanup = (): void => {
  afterAll(async () => {
    const admin = new Admin({ clientId: `${runId}-cleanup`, bootstrapBrokers: [...brokers] })
    for (const group of groups) await admin.deleteGroups({ groups: [group] }).catch(() => undefined)
    for (const topic of topics) await admin.deleteTopics({ topics: [topic] }).catch(() => undefined)
    await admin.close()
  })
}

export const sleep = (millis: number) => new Promise((resolve) => setTimeout(resolve, millis))

export const eventually = async <A>(check: () => Promise<A | undefined>, withinMillis = 30_000): Promise<A> => {
  const deadline = Date.now() + withinMillis
  for (;;) {
    const found = await check()
    if (found !== undefined) return found
    if (Date.now() > deadline) throw new Error("timed out waiting")
    await sleep(100)
  }
}

export type Record = {
  readonly topic: string
  readonly partition: number
  readonly offset: bigint
  readonly key: string
  readonly value: string
  readonly headers: ReadonlyMap<string, string>
}

/** Reads `topic` from the beginning with a group of its own, until `count` records have arrived or time runs out. */
export const readTopic = async (topic: string, count: number, withinMillis = 20_000): Promise<readonly Record[]> => {
  const consumer = new Consumer({
    clientId: `${runId}-reader`,
    groupId: `${runId}-reader-${randomUUID().slice(0, 8)}`,
    bootstrapBrokers: [...brokers],
    deserializers: stringDeserializers,
    autocreateTopics: true,
  })
  const stream = await consumer.consume({ topics: [topic], mode: "earliest", autocommit: false, maxWaitTime: 500 })
  const records: Record[] = []
  const deadline = setTimeout(() => void stream.close(), withinMillis)
  try {
    for await (const message of stream) {
      records.push({ topic: message.topic, partition: message.partition, offset: message.offset, key: message.key, value: message.value, headers: message.headers })
      if (records.length >= count) break
    }
  } finally {
    clearTimeout(deadline)
    await stream.close()
    await consumer.close(true)
  }
  return records
}

/** True once `groupId` has committed everything in `topic`: for every partition, the committed offset is the end. */
export const isDrained = async (groupId: string, topic: string): Promise<boolean> => {
  const consumer = new Consumer({ clientId: `${runId}-lag`, groupId, bootstrapBrokers: [...brokers], autocreateTopics: true })
  try {
    const ends = (await consumer.listOffsets({ topics: [topic] })).get(topic) ?? []
    const committed = (await consumer.listCommittedOffsets({ topics: [{ topic, partitions: ends.map((_end, partition) => partition) }] })).get(topic) ?? []
    return ends.every((end, partition) => end === 0n || committed[partition] === end)
  } finally {
    await consumer.close(true)
  }
}

/** Publishes a message as it is, for the ones a well-behaved publisher would not send. */
export const sendRaw = async (topic: string, { key, value, eventId }: { readonly key: string; readonly value: string; readonly eventId: string }): Promise<void> => {
  const producer = new Producer({ clientId: `${runId}-raw`, bootstrapBrokers: [...brokers], serializers: stringSerializers, autocreateTopics: true })
  try {
    await producer.send({ messages: [{ topic, key, value, headers: { "event-id": eventId } }] })
  } finally {
    await producer.close()
  }
}
