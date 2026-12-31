import { defineConfig } from "drizzle-kit"

// Migrations for the demo tables, which the Postgres test applies to its own database.
export default defineConfig({
  dialect: "postgresql",
  schema: "./examples/codegen-demo/*/db.schema.ts",
  out: "./examples/codegen-demo/migrations",
})
