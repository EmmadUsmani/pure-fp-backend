import { defineConfig } from "drizzle-kit"

// Generates the framework's own migrations; the app has its own config for its tables.
export default defineConfig({
  dialect: "postgresql",
  schema: ["./src/dedup/processedRequests.ts", "./src/outbox/schema.ts", "./src/workflow-store/db/schema.ts"],
  out: "./migrations",
})
