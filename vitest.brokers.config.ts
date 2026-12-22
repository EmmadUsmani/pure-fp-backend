import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    // Needs Kafka and RabbitMQ (and Postgres): `docker compose up -d db kafka rabbitmq`.
    include: ["test/brokers/**/*.test.ts"],
    fileParallelism: false,
    testTimeout: 60_000,
  },
})
