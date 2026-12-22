import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    include: ["test/**/*.sim.test.ts"],
    // A whole seeded run of the system per test, so allow it more than the default five seconds.
    testTimeout: 120_000,
  },
})
