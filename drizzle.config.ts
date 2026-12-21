import { defineConfig } from "drizzle-kit"

export default defineConfig({
  dialect: "postgresql",
  schema: ["./adapters/pg/schema/index.ts", "./app/db/processedRequests.ts"],
  out: "./adapters/pg/migrations",
})
