import { afterEach, describe, expect, it, vi } from "vitest"
import { main } from "./main.ts"

// Everything past the argument and environment checks needs a database (inspect.pg.test.ts).
describe("cli/main", () => {
  afterEach(() => vi.restoreAllMocks())

  it("rejects a PFB_PAYLOAD_KEY that is not 32 hex-encoded bytes before running anything", async () => {
    const printed = vi.spyOn(console, "error").mockImplementation(() => undefined)
    expect(await main(["workflow:inspect", "wf-1"], { PFB_PAYLOAD_KEY: "abcd" })).toBe(1)
    expect(printed).toHaveBeenCalledWith("error: AES-256-GCM needs a 32-byte key, got 2")
  })

  it("prints the usage and exits 2 for a bad command line", async () => {
    const printed = vi.spyOn(console, "log").mockImplementation(() => undefined)
    expect(await main(["workflow:replay", "wf-1"], {})).toBe(2)
    expect(String(printed.mock.calls[0]?.[0])).toContain("usage: node src/app/cli/main.ts")
  })
})
