import { readdirSync } from "node:fs"
import { replayCorpus, type CorpusEntry } from "@pure-fp-backend/framework/testing"
import { describe, expect, it } from "vitest"
import { workflows } from "./cli/registry.ts"
import { historiesDirectory, loadHistoryFixture } from "./history.fixtures.ts"

/** The workflow and input each recorded history in `historiesDirectory` came from. */
const recordedFrom: Readonly<Record<string, Pick<CorpusEntry, "workflow" | "input">>> = {
  "double-charge": { workflow: "checkout", input: { orderId: "o1" } },
}

const fixtureNames = readdirSync(historiesDirectory)
  .filter((file) => file.endsWith(".history.json"))
  .map((file) => file.replace(/\.history\.json$/, ""))
  .sort()

describe("the recorded histories", () => {
  it("are all listed with the workflow they were recorded from", () => {
    expect(fixtureNames).toEqual(Object.keys(recordedFrom).sort())
  })
})

replayCorpus(
  workflows,
  fixtureNames.map((name) => ({ name, ...recordedFrom[name]!, history: loadHistoryFixture(name) })),
)
