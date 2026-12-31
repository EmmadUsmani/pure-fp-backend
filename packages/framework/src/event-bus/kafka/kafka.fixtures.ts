import { randomUUID } from "node:crypto"
import { Admin, Consumer, stringDeserializers } from "@platformatic/kafka"
import { afterAll } from "vitest"
import { parseBrokers } from "./brokers.ts"

export const brokers = parseBrokers(process.env.KAFKA_BROKERS ?? "localhost:59092")

/** Every name a run creates starts with this, so runs against one broker never see each other's topics. */
export const runId = `t${randomUUID().slice(0, 8)}`

const topics = new Set<string>()

/** Remembers a topic the run creates, so `afterAll` deletes it. */
export const trackTopic = (name: string): string => {
  topics.add(name)
  return name
}

/** Deletes the topics the run created. */
export const useCleanup = (): void => {
  afterAll(async () => {
    const admin = new Admin({ clientId: `${runId}-cleanup`, bootstrapBrokers: [...brokers] })
    for (const topic of topics) await admin.deleteTopics({ topics: [topic] }).catch(() => undefined)
    await admin.close()
  })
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
