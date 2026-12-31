import * as fc from "fast-check"
import { defineWorkflow, drive, type Request } from "@pure-fp-backend/framework"
import { describe, expect, it } from "vitest"
import { cancel } from "./transitions.pure.ts"
import { getOrder, handleOrderCommand } from "./workflows.pure.ts"
import type { Command } from "./types.pure.ts"
import { fakeBackend, type SaveScript } from "./fakeBackend.fixtures.ts"
import { cancelledFromPending, o1, pending } from "./orders.fixtures.ts"

const types = (requests: readonly Request[]) => requests.map((request) => request.type)

const handle = defineWorkflow({ name: "test.handle" }, (input: { readonly command: Command }) =>
  handleOrderCommand(o1, input.command),
)
const cancelCommand: Command = { type: "CancelOrder", reason: "customer" }

describe("orders.get", () => {
  it("returns the stored order", () => {
    const backend = fakeBackend({ orders: [pending] })
    expect(drive(getOrder, { orderId: o1 }, backend.respond).output).toEqual({ ok: true, value: pending })
  })

  it("reports OrderNotFound", () => {
    const backend = fakeBackend()
    expect(drive(getOrder, { orderId: o1 }, backend.respond).output).toEqual({
      ok: false,
      error: { tag: "OrderNotFound" },
    })
  })

  it("propagates Unavailable", () => {
    const backend = fakeBackend({ unavailable: ["orders/Load"] })
    expect(drive(getOrder, { orderId: o1 }, backend.respond).output).toMatchObject({
      ok: false,
      error: { tag: "Unavailable", requestType: "orders/Load" },
    })
  })
})

describe("handleOrderCommand", () => {
  it("retries a version conflict by reloading and deciding again", () => {
    const backend = fakeBackend({
      orders: [pending],
      saves: ["conflict"],
      onConflict: (store) => store.set(o1, { order: cancel(pending, "outOfStock"), version: 2 }),
    })
    const { output } = drive(handle, { command: cancelCommand }, backend.respond)
    expect(output).toEqual({ ok: true, value: cancel(pending, "outOfStock") })
    expect(types(backend.requests)).toEqual(["orders/Load", "orders/Save", "orders/Load"])
  })

  it("saves again with the reloaded version when the retry still has work to do", () => {
    const backend = fakeBackend({
      orders: [pending],
      saves: ["conflict"],
      onConflict: (store) => store.set(o1, { order: pending, version: 5 }),
    })
    const { output, history } = drive(handle, { command: cancelCommand }, backend.respond)
    expect(output).toEqual({ ok: true, value: cancelledFromPending })
    expect(types(history.map((entry) => entry.request))).toEqual([
      "orders/Load",
      "orders/Save",
      "orders/Load",
      "orders/Save",
    ])
    expect(backend.store.get(o1)?.version).toBe(6)
  })

  it("gives up with TooMuchContention after three conflicts", () => {
    const backend = fakeBackend({ orders: [pending], saves: ["conflict", "conflict", "conflict", "ok"] })
    const { output } = drive(handle, { command: cancelCommand }, backend.respond)
    expect(output).toEqual({ ok: false, error: { tag: "TooMuchContention" } })
    expect(types(backend.requests).filter((type) => type === "orders/Save")).toHaveLength(3)
  })

  it("propagates Unavailable from a save without retrying", () => {
    const backend = fakeBackend({ orders: [pending], saves: ["unavailable"] })
    const { output } = drive(handle, { command: cancelCommand }, backend.respond)
    expect(output).toMatchObject({ ok: false, error: { tag: "Unavailable", requestType: "orders/Save" } })
    expect(types(backend.requests)).toEqual(["orders/Load", "orders/Save"])
  })

  it("never saves more than three times and succeeds only if a save succeeded", async () => {
    const script = fc.array(fc.constantFrom<SaveScript>("ok", "conflict", "unavailable"), { maxLength: 6 })
    await fc.assert(
      fc.property(script, (saves) => {
        const backend = fakeBackend({ orders: [pending], saves })
        const { output, history } = drive(handle, { command: cancelCommand }, backend.respond)
        const saveRequests = history.filter((entry) => entry.request.type === "orders/Save")
        const firstSettled = Array.from({ length: 3 }, (_, index) => saves[index] ?? "ok").find(
          (outcome) => outcome !== "conflict",
        )
        expect(saveRequests.length).toBeLessThanOrEqual(3)
        expect(output.ok).toBe(firstSettled === "ok")
        if (output.ok) expect(saveRequests.some((entry) => (entry.result as { ok: boolean }).ok)).toBe(true)
        if (firstSettled === undefined) expect(output).toEqual({ ok: false, error: { tag: "TooMuchContention" } })
      }),
    )
  })
})
