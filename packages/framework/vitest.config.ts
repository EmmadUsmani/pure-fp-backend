import { defineConfig } from "vitest/config"

// `pnpm test` inside the package: the same selection as the root config. Postgres tests run from the root with `pnpm test:pg`.
export default defineConfig({
  test: {
    include: ["**/*.test.ts"],
    exclude: ["**/*.pg.test.ts", "**/*.brokers.test.ts", "**/*.sim.test.ts", "**/node_modules/**", "**/dist/**"],
  },
})
