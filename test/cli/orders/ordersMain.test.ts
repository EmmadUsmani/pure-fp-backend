import { afterEach, describe, expect, it, vi } from "vitest"
import { main } from "../../../cli/ordersMain.ts"

describe("cli/ordersMain", () => {
  afterEach(() => vi.restoreAllMocks())

  it("runs a command on the in-memory backend without DATABASE_URL, one process's memory only", async () => {
    const printed = vi.spyOn(console, "log").mockImplementation(() => undefined)
    expect(await main(["place", "--line", "sku-a:1:100"], {})).toBe(0)
    expect(JSON.parse(String(printed.mock.calls[0]?.[0]))).toMatchObject({ status: "pending", totalCents: 100 })
    expect(await main(["get", "an-order-from-another-process"], {})).toBe(1)
  })

  it("exits 1 for an order the domain refuses and 2 with the usage for a bad command line", async () => {
    const printed = vi.spyOn(console, "log").mockImplementation(() => undefined)
    expect(await main(["place"], {})).toBe(1)
    expect(await main(["bogus"], {})).toBe(2)
    expect(String(printed.mock.calls.at(-1)?.[0])).toContain("usage: node cli/ordersMain.ts")
  })
})
