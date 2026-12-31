import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const script = fileURLToPath(new URL("./trace-to-fixture.mjs", import.meta.url))
const here = (file: string) => fileURLToPath(new URL(`../src/modules/checkout/${file}`, import.meta.url))

const convert = (trace: string, name = "case"): unknown => {
  const outDir = mkdtempSync(join(tmpdir(), "trace-to-fixture-"))
  execFileSync(process.execPath, [script, name, "--out", outDir], { input: trace })
  return JSON.parse(readFileSync(join(outDir, `${name}.history.json`), "utf8"))
}

const state = (number: number, history: string) => `State ${number}: <respond("ok") line 1, col 1 to line 1, col 2 of module ProgramCode>\n/\\ history = ${history}\n/\\ crashes = 0\n`

describe("trace-to-fixture", () => {
  it("turns the captured double-charge counterexample into the checked-in fixture", () => {
    const trace = readFileSync(here("double-charge.trace.txt"), "utf8")
    expect(convert(trace, "double-charge")).toEqual(JSON.parse(readFileSync(here("double-charge.history.json"), "utf8")))
  })

  it("keeps the entries of the captured counterexample in order, up to the capture the provider charged twice", () => {
    const history = convert(readFileSync(here("double-charge.trace.txt"), "utf8")) as readonly { path: string; request: { type: string } }[]
    expect(history.map((entry) => `${entry.path} ${entry.request.type}`)).toEqual([
      "0 orders/Load",
      "1 framework/All",
      "2 framework/All",
      "3 orders/Load",
      "4 orders/Save",
      "5 framework/Now",
      "6 framework/AwaitAny",
      "7 payments/Capture",
    ])
  })

  it("reads sequences, records, strings, numbers, booleans and Undefined, from the last state only", () => {
    const trace = [
      "Error: Invariant atMostOneCharge is violated.",
      state(1, "<<>>"),
      state(
        2,
        `<< [ result |-> [ ok |-> TRUE, value |-> << "a, b", -3, FALSE, Undefined >> ],\n     path |-> "0",\n     request |-> [type |-> "framework/Now", payload |-> Undefined] ],\n   [ path |-> "1", request |-> [type |-> "say \\"hi\\"", payload |-> <<>>], result |-> Undefined ] >>`,
      ),
    ].join("\n")
    expect(convert(trace)).toEqual([
      { path: "0", request: { type: "framework/Now" }, result: { ok: true, value: ["a, b", -3, false, null] } },
      { path: "1", request: { type: 'say "hi"', payload: [] } },
    ])
  })

  it("fails on output that holds no trace", () => {
    expect(() => convert("Model checking completed. No error has been found.", "none")).toThrow()
  })
})
