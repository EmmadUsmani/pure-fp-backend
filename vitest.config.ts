import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    include: ["**/*.test.ts"],
    // `test:pg` needs Postgres, `test:brokers` needs the brokers too; `test:sim` runs the seeded whole-system simulation.
    exclude: ["**/*.pg.test.ts", "**/*.brokers.test.ts", "**/*.sim.test.ts", "**/node_modules/**", "**/dist/**"],
  },
})
