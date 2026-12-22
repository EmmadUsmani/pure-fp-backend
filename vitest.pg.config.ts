import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    include: ["test/pg/**/*.test.ts", "packages/*/test/pg/**/*.test.ts"],
    // The files share one database and truncate it between tests.
    fileParallelism: false,
  },
})
