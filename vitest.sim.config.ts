import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    include: ["test/simulation/**/*.test.ts"],
    env: { PFB_SIMULATION: "1" },
    // A whole seeded run of the system per test, so allow it more than the default five seconds.
    testTimeout: 120_000,
  },
})
