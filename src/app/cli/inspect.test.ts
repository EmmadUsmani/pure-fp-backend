import { call, defineWorkflow, type Request } from "@pure-fp-backend/framework"
import { describe, expect, it } from "vitest"
import { inspect } from "@pure-fp-backend/framework/cli"
import { checkout } from "../../modules/checkout/index.pure.ts"
import { LoadOrder } from "../../modules/orders/index.pure.ts"
import { o1 } from "../../modules/orders/orders.fixtures.ts"
import { checkoutId, checkoutRun, parsed, seededContext } from "./cli.fixtures.ts"

describe("workflow:inspect", () => {
  it("prints the instance summary, the history table and where replay stands", async () => {
    const { context, text } = await seededContext()
    expect(await inspect(context, checkoutId, { json: false })).toBe(0)
    const lines = text().split("\n")

    expect(lines).toContain("workflow  checkout (checkout-o-1)")
    expect(lines).toContain("version   1")
    expect(lines).toContain("run       1")
    expect(lines).toContain("status    completed")
    expect(lines).toContain("waiting   -")
    expect(lines).toContain("lease     -")
    expect(lines).toContain("parent    -")
    expect(lines).toContain(`input     {"orderId":"o-1"}`)
    expect(lines).toContain(`output    {"ok":true,"value":{"orderId":"o-1","chargeId":"charge-1"}}`)
    expect(lines).toContain("history (12 entries)")
    expect(lines).toContain(`replay: done {"ok":true,"value":{"orderId":"o-1","chargeId":"charge-1"}}`)
    expect(lines.find((line) => line.startsWith("#"))).toMatch(/^#\s+path\s+request\s+payload\s+ok\s+result$/)
    expect(lines.find((line) => line.includes("payments/Capture"))).toMatch(
      /^7\s+7\s+payments\/Capture\s+\{"orderId":"o-1","authorizationId":"auth-1".*…\s+ok\s+\{"chargeId":"charge-1"\}$/,
    )
  })

  it("cuts long payloads and results with an ellipsis", async () => {
    const { context, text } = await seededContext()
    await inspect(context, checkoutId, { json: false })
    const loadRow = text().split("\n").find((line) => /^0\s+0\s+orders\/Load/.test(line))
    expect(loadRow).toContain("…")
    expect(loadRow?.length).toBeLessThan(140)
  })

  it("shows what a parked instance waits on, who leases it, its parent and what it would do next", async () => {
    const { context, store, text } = await seededContext()
    const { history } = checkoutRun()
    await store.create({ id: "parked", name: "checkout", version: 1, input: { orderId: o1 }, parentId: "parent-1" })
    for (const [length, entry] of history.slice(0, 6).entries()) await store.append("parked", entry, length)
    await store.setStatus("parked", {
      status: "waiting",
      waiting: { kind: "signal", signals: ["payment.authorized", "order.cancelled"], deadlineEpochMillis: 2_800_000 },
    })
    await store.claim("worker-a", 3_000_000, 30_000, 10)

    expect(await inspect(context, "parked", { json: false })).toBe(0)
    const lines = text().split("\n")
    expect(lines).toContain("status    waiting")
    expect(lines).toContain("waiting   signal payment.authorized | order.cancelled, deadline 1970-01-01T00:46:40.000Z")
    expect(lines).toContain("parent    parent-1")
    expect(lines.find((line) => line.startsWith("lease"))).toMatch(/^lease\s+worker-a until 1970-01-01T00:50:30\.000Z$/)
    expect(lines.find((line) => line.startsWith("replay:"))).toMatch(/^replay: next framework\/AwaitAny .* \(step 6\)$/)
    expect(lines.some((line) => line.startsWith("output"))).toBe(false)
  })

  it("reports a failed instance's error", async () => {
    const { context, store, text } = await seededContext()
    await store.create({ id: "broken", name: "checkout", version: 1, input: { orderId: o1 } })
    await store.setStatus("broken", { status: "failed", error: "boom" })
    await inspect(context, "broken", { json: false })
    expect(text()).toContain("error     boom")
    expect(text()).toContain("history (0 entries)")
  })

  it("says so and exits 1 for an unknown id", async () => {
    const { context, text } = await seededContext()
    expect(await inspect(context, "nope", { json: false })).toBe(1)
    expect(text()).toBe(`error: no workflow instance with id "nope"`)
  })

  it("still prints the history when the workflow is not registered, and says replay is unavailable", async () => {
    const { context, text } = await seededContext({ workflows: [] })
    expect(await inspect(context, checkoutId, { json: false })).toBe(0)
    expect(text()).toContain("history (12 entries)")
    expect(text()).toContain("payments/Capture")
    expect(text()).toContain(`replay: unavailable (workflow "checkout" is not registered)`)
  })

  it("does the same when only another version of the workflow is registered", async () => {
    const { context, text } = await seededContext({ workflows: [{ ...checkout, version: 2 }] })
    await inspect(context, checkoutId, { json: false })
    expect(text()).toContain(`replay: unavailable (workflow "checkout" is registered, but not at version 1)`)
  })

  it("reports nonDeterminism when the registered code no longer yields what was recorded", async () => {
    const changed = defineWorkflow({ name: "checkout", durability: "durable" }, function* (input: { orderId: string }) {
      yield* call(LoadOrder.make({ orderId: input.orderId as never }))
      yield { type: "inventory/Surprise", payload: {} } satisfies Request
      return undefined
    })
    const { context, text } = await seededContext({ workflows: [changed] })
    expect(await inspect(context, checkoutId, { json: false })).toBe(0)
    expect(text()).toMatch(
      /replay: nonDeterminism at step 1: recorded framework\/All .*, the code now yields inventory\/Surprise \{\}/,
    )
  })

  it("shows the empty history of a new instance, which would start with its first request", async () => {
    const { context, store, text } = await seededContext()
    await store.create({ id: "fresh", name: "checkout", version: 1, input: { orderId: o1 } })
    await inspect(context, "fresh", { json: false })
    expect(text()).toContain("  (empty)")
    expect(text()).toMatch(/replay: next orders\/Load \{"orderId":"o-1"\} \(step 0\)/)
  })

  describe("--json", () => {
    it("prints the instance, every history entry in full and the replay position", async () => {
      const { context, text } = await seededContext()
      expect(await inspect(context, checkoutId, { json: true })).toBe(0)
      const report = parsed(text())
      expect(Object.keys(report)).toEqual(["instance", "history", "position"])
      expect(report.instance).toMatchObject({
        id: checkoutId,
        name: "checkout",
        version: 1,
        runNumber: 1,
        status: "completed",
        input: { orderId: "o-1" },
        output: { ok: true, value: { orderId: "o-1", chargeId: "charge-1" } },
      })
      const history = report.history as readonly Record<string, unknown>[]
      expect(history).toHaveLength(12)
      expect(history[7]).toMatchObject({
        index: 7,
        path: "7",
        outcome: "ok",
        request: { type: "payments/Capture" },
        result: { ok: true, value: { chargeId: "charge-1" } },
      })
      expect(report.position).toEqual({ tag: "done", output: { ok: true, value: { orderId: "o-1", chargeId: "charge-1" } } })
    })

    it("prints the errors as JSON too", async () => {
      const { context, text } = await seededContext({ workflows: [] })
      expect(await inspect(context, "nope", { json: true })).toBe(1)
      expect(parsed(text())).toEqual({ error: `no workflow instance with id "nope"` })
    })

    it("marks the position unavailable for an unregistered workflow", async () => {
      const { context, text } = await seededContext({ workflows: [] })
      await inspect(context, checkoutId, { json: true })
      expect(parsed(text()).position).toEqual({ tag: "unavailable", reason: `workflow "checkout" is not registered` })
    })
  })

})
