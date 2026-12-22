import { defineConfig } from "drizzle-kit"

// Generates the framework's own migrations; the app has its own config for its tables.
export default defineConfig({
  dialect: "postgresql",
  schema: ["./src/db/processedRequests.ts", "./src/adapters/pg/schema/index.ts"],
  out: "./migrations",
})
