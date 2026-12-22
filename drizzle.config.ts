import { defineConfig } from "drizzle-kit"

// The app's own tables; the framework's (`processed_requests`, the outbox, the `workflow` schema) are migrated by the package.
export default defineConfig({
  dialect: "postgresql",
  schema: "./adapters/pg/schema/index.ts",
  out: "./adapters/pg/migrations",
})
