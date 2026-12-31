import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    include: ["**/*.pg.test.ts"],
    // The files share one database and truncate it between tests.
    fileParallelism: false,
  },
})
