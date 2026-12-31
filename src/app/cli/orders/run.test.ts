import { describe, expect, it } from "vitest"
import { memoryOrderStore } from "../../../modules/orders/index.ts"
import { memoryStockStore } from "../../../modules/inventory/index.ts"
import { memoryWorkflowStore } from "@pure-fp-backend/framework/workflow-store/memory"
import { checkoutHandlers } from "../../../modules/checkout/index.ts"
import { combineHandlers, inspectHandlers } from "@pure-fp-backend/framework/runtime"
import { runOrders } from "./run.ts"

const setup = () => {
  const orders = memoryOrderStore()
  const workflows = memoryWorkflowStore()
  const handlers = combineHandlers(orders.handlers, memoryStockStore().handlers, checkoutHandlers(workflows), inspectHandlers(workflows))
  const printed: string[] = []
  const run = async (...argv: string[]) => {
    printed.length = 0
    const code = await runOrders(argv, { handlers, out: (line) => printed.push(line) })
    return { code, text: printed.join("\n"), json: () => JSON.parse(printed.join("\n")) as Record<string, unknown> }
  }
  return { orders, run }
}

const place = ["place", "--line", "sku-a:2:500", "--line", "sku-b:1:250"]

describe("orders place / get / cancel", () => {
  it("places, reads and cancels an order, printing JSON", async () => {
    const { run } = setup()

    const placed = await run(...place)
    expect(placed.code).toBe(0)
    expect(placed.json()).toMatchObject({ status: "pending", totalCents: 1250 })
    const id = placed.json().id as string

    const fetched = await run("get", id)
    expect(fetched.code).toBe(0)
    expect(fetched.json()).toEqual(placed.json())

    const cancelled = await run("cancel", id, "--reason", "customer")
    expect(cancelled.code).toBe(0)
    expect(cancelled.json()).toMatchObject({ id, status: "cancelled", reason: "customer" })
    expect((await run("get", id)).json()).toMatchObject({ status: "cancelled" })
  })

  it("places the lines it was given", async () => {
    const { run } = setup()
    expect((await run(...place)).json().lines).toEqual([
      { sku: "sku-a", quantity: 2, unitPriceCents: 500 },
      { sku: "sku-b", quantity: 1, unitPriceCents: 250 },
    ])
  })

  it("places one order for two runs with the same --idempotency-key, and two without", async () => {
    const { orders, run } = setup()
    const first = await run(...place, "--idempotency-key", "cart-1")
    const retry = await run(...place, "--idempotency-key", "cart-1")
    expect(retry.json()).toEqual(first.json())
    expect(orders.snapshot().size).toBe(1)

    await run(...place)
    await run(...place)
    expect(orders.snapshot().size).toBe(3)
  })

  it("exits 1 with the error's tag for an order that does not exist", async () => {
    const { run } = setup()
    const missing = await run("get", "nope")
    expect(missing.code).toBe(1)
    expect(missing.json()).toEqual({ error: "OrderNotFound" })
    expect((await run("cancel", "nope", "--reason", "customer")).code).toBe(1)
  })

  it("exits 1 for an order the domain refuses, and stores nothing", async () => {
    const { orders, run } = setup()
    const refused = await run("place", "--idempotency-key", "empty")
    expect(refused.code).toBe(1)
    expect(refused.json()).toHaveProperty("error")
    expect(orders.snapshot().size).toBe(0)
  })

  it("exits 1 when an adapter is missing, as the workflow reports it", async () => {
    const printed: string[] = []
    expect(await runOrders(["get", "o-1"], { handlers: {}, out: (line) => printed.push(line) })).toBe(1)
    expect(JSON.parse(printed.join("\n"))).toEqual({ error: "Unavailable" })
  })
})

describe("orders usage errors exit 2", () => {
  const bad: readonly (readonly string[])[] = [
    [],
    ["frobnicate"],
    ["get"],
    ["get", "a", "b"],
    ["get", "a", "--reason", "customer"],
    ["cancel", "o-1"],
    ["cancel", "o-1", "--reason", "boredom"],
    ["cancel", "o-1", "--reason", "customer", "--line", "a:1:1"],
    ["place", "extra"],
    ["place", "--line", "sku-a:2"],
    ["place", "--line", "sku-a:2:5:9"],
    ["place", "--line", "sku-a:two:5"],
    ["place", "--line", "sku-a:-1:5"],
    ["place", "--line", ":1:5"],
    ["place", "--bogus"],
  ]

  it.each(bad)("%j", async (...argv) => {
    const { run } = setup()
    const result = await run(...argv)
    expect(result.code).toBe(2)
    expect(result.text).toContain("usage: node src/app/cli/ordersMain.ts")
  })
})
