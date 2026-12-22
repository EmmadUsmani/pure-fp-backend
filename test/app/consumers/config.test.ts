import { describe, expect, it } from "vitest"
import { parseConfig } from "../../../app/roles/index.ts"

const database = { DATABASE_URL: "postgres://pfb:pfb@127.0.0.1:55432/pfb" }

describe("parseConfig and Kafka", () => {
  it("has no brokers unless KAFKA_BROKERS is set", () => {
    const config = parseConfig([], database)
    expect(config.ok && config.value.kafkaBrokers).toBeUndefined()
    const empty = parseConfig([], { ...database, KAFKA_BROKERS: "" })
    expect(empty.ok && empty.value.kafkaBrokers).toBeUndefined()
  })

  it("reads a comma-separated KAFKA_BROKERS", () => {
    expect(parseConfig(["--role=relay"], { ...database, KAFKA_BROKERS: "kafka-1:9092, kafka-2:9092" })).toMatchObject({
      ok: true,
      value: { role: "relay", kafkaBrokers: ["kafka-1:9092", "kafka-2:9092"] },
    })
  })

  it("accepts --role=consumer with a database and brokers", () => {
    expect(parseConfig(["--role=consumer"], { ...database, KAFKA_BROKERS: "kafka:29092" })).toMatchObject({ ok: true, value: { role: "consumer" } })
  })

  it("refuses --role=consumer without brokers, or without a database", () => {
    const withoutBrokers = parseConfig(["--role=consumer"], database)
    expect(!withoutBrokers.ok && withoutBrokers.error).toBe("--role=consumer needs KAFKA_BROKERS: the consumer reads from Kafka")
    const withoutDatabase = parseConfig(["--role=consumer"], { KAFKA_BROKERS: "kafka:29092" })
    expect(!withoutDatabase.ok && withoutDatabase.error).toContain("--role=consumer needs DATABASE_URL")
  })

  it("keeps every role in memory working without Kafka", () => {
    expect(parseConfig([], {})).toMatchObject({ ok: true, value: { role: "all" } })
  })
})
