import { describe, expect, it } from "vitest"
import { parseConfig } from "../../../app/roles/index.ts"

const database = { DATABASE_URL: "postgres://pfb:pfb@127.0.0.1:55432/pfb" }

describe("parseConfig and RabbitMQ", () => {
  it("has no RabbitMQ unless RABBITMQ_URL is set", () => {
    const config = parseConfig([], database)
    expect(config.ok && config.value.rabbitUrl).toBeUndefined()
    const empty = parseConfig([], { ...database, RABBITMQ_URL: "" })
    expect(empty.ok && empty.value.rabbitUrl).toBeUndefined()
  })

  it("reads RABBITMQ_URL for the consumer role, next to the Kafka brokers", () => {
    expect(
      parseConfig(["--role=consumer"], { ...database, KAFKA_BROKERS: "kafka:29092", RABBITMQ_URL: "amqp://pfb:pfb@rabbitmq:5672" }),
    ).toMatchObject({ ok: true, value: { role: "consumer", rabbitUrl: "amqp://pfb:pfb@rabbitmq:5672" } })
  })

  it("keeps the memory-mode application working without it", () => {
    expect(parseConfig([], {})).toMatchObject({ ok: true, value: { role: "all" } })
  })
})
