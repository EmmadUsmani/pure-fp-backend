import { describe, expect, it } from "vitest"
import { runSimulation, SimulationFailure } from "../../app/testkit/simulation/index.ts"

const seedCount = Number(process.env.SIM_SEEDS ?? 200)
const onlySeed = process.env.SIM_SEED === undefined ? undefined : Number(process.env.SIM_SEED)
const seeds = onlySeed === undefined ? Array.from({ length: seedCount }, (_, index) => index + 1) : [onlySeed]

/** `pnpm test:sim` sets `PFB_SIMULATION`; the default `pnpm test` collects this file and skips it. */
describe.skipIf(process.env.PFB_SIMULATION === undefined)("the whole system under seeded faults", () => {
  it.each(seeds)("seed %i keeps every invariant and settles", async (seed) => {
    try {
      const { trace } = await runSimulation({ seed })
      if (onlySeed !== undefined) process.stdout.write(`${trace.join("\n")}\n`)
    } catch (thrown) {
      if (onlySeed !== undefined && thrown instanceof SimulationFailure) process.stdout.write(`${thrown.trace.join("\n")}\n`)
      throw thrown
    }
  })

  it("replays the same trace from the same seed", async () => {
    const first = await runSimulation({ seed: 7 })
    const second = await runSimulation({ seed: 7 })
    expect(second.trace).toEqual(first.trace)
    expect(second.summary).toEqual(first.summary)
  })
})
