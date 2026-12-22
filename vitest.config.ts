import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts", "packages/*/test/**/*.test.ts"],
    // Needs Postgres: run with `pnpm test:pg`.
    // `test:pg` needs Postgres; `test:sim` runs the seeded whole-system simulation.
    exclude: ["test/pg/**", "packages/*/test/pg/**", "test/brokers/**", "test/**/*.sim.test.ts", "**/node_modules/**"],
  },
})
