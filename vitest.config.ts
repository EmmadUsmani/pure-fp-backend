import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // Needs Postgres: run with `pnpm test:pg`.
    exclude: ["test/pg/**", "**/node_modules/**"],
  },
})
