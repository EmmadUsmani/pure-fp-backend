import { describe, expect, it } from "vitest"
import { checkout } from "../../../core/checkout/index.ts"
import type { Hold } from "../../../core/inventory/index.ts"
import type { Order } from "../../../core/orders/index.ts"
import { CapturePayment, VoidAuthorization } from "../../../core/payments/index.ts"
import { drive, replay, AwaitAny, All, type Request } from "../../../core/workflow/index.ts"
import { cancelledFromReserved, cents, holdId, o1, paid, pending, quantity, sku } from "../orders/fixtures.ts"
import { makeWorld, type Blip, type WorldOptions } from "./world.ts"

const skuA = sku("sku-a")
const skuB = sku("sku-b")
const plentiful = [
  { sku: skuA, onHand: 5 },
  { sku: skuB, onHand: 5 },
] as const

const run = (options: WorldOptions = {}) => {
  const world = makeWorld({ orders: [pending], stock: plentiful, ...options })
  const { output, history } = drive(checkout, { orderId: o1 }, world.respond)
  return { world, output, history }
}

const settled = (world: ReturnType<typeof makeWorld>, skuValue: string) => world.stockItem(skuValue)?.settled.map((entry) => entry.outcome)

const cancelledWith = (order: Order | undefined) =>
  order?.status === "cancelled" ? { reason: order.reason, from: order.cancelledFrom } : order?.status

describe("checkout: the happy path", () => {
  it("pays the order, charges once and commits every hold", () => {
    const { world, output } = run()
    expect(output).toEqual({ ok: true, value: { orderId: o1, chargeId: "charge-1" } })
    expect(world.order(o1)).toMatchObject({ status: "paid", chargeId: "charge-1", holdIds: ["o-1:sku-a", "o-1:sku-b"] })
    expect(world.charges).toEqual([{ chargeId: "charge-1", authorizationId: "auth-1", amountCents: 1250 }])
    expect(world.refunds).toEqual([])
    expect(world.activeHolds()).toEqual([])
    expect(settled(world, "sku-a")).toEqual(["committed"])
    expect(settled(world, "sku-b")).toEqual(["committed"])
    expect([world.stockItem("sku-a")?.onHand, world.stockItem("sku-b")?.onHand]).toEqual([3, 4])
  })

  it("reserves all lines in one parallel step and captures with the reserved holds as the capability", () => {
    const { world } = run()
    const firstAll = world.requests.find((request) => request.type === All.type)
    expect((firstAll?.payload as { requests: readonly Request[] }).requests.map((request) => request.type)).toEqual([
      "inventory/Load",
      "inventory/Load",
    ])
    const captured = world.requests.find((request) => request.type === CapturePayment.type)
    expect(captured?.payload).toEqual({
      orderId: o1,
      authorizationId: "auth-1",
      amountCents: 1250,
      holds: [
        { holdId: "o-1:sku-a", orderId: o1, quantity: 2, sku: "sku-a" },
        { holdId: "o-1:sku-b", orderId: o1, quantity: 1, sku: "sku-b" },
      ],
    })
  })

  it("waits for the payment for at most 30 minutes from the recorded clock", () => {
    const { world } = run({ nowEpochMillis: 5_000 })
    const awaiting = world.requests.find((request) => request.type === AwaitAny.type)
    expect(awaiting).toEqual(AwaitAny.make({ signals: ["payment.authorized", "order.cancelled"], deadlineEpochMillis: 5_000 + 1_800_000 }))
  })
})

describe("checkout: nothing to do", () => {
  it.each([
    ["paid", paid],
    ["cancelled", cancelledFromReserved],
  ])("a %s order is not pending: it fails without touching anything", (status, order) => {
    const { world, output } = run({ orders: [order] })
    expect(output).toEqual({ ok: false, error: { tag: "NotPending", status } })
    expect(world.types()).toEqual(["orders/Load"])
  })

  it("an unknown order is reported", () => {
    const { output } = run({ orders: [] })
    expect(output).toEqual({ ok: false, error: { tag: "OrderNotFound" } })
  })
})

describe("checkout: every cancellation leaves no active holds and no charge", () => {
  const expectUntouchedMoney = (world: ReturnType<typeof makeWorld>) => {
    expect(world.activeHolds()).toEqual([])
    expect(world.charges).toEqual([])
    expect(world.refunds).toEqual([])
  }

  it("out of stock on one of two lines: cancels as outOfStock and releases the hold that succeeded", () => {
    const { world, output } = run({ stock: [{ sku: skuA, onHand: 5 }, { sku: skuB, onHand: 0 }] })
    expect(output).toEqual({ ok: false, error: { tag: "OutOfStock" } })
    expect(cancelledWith(world.order(o1))).toEqual({ reason: "outOfStock", from: "pending" })
    expect(settled(world, "sku-a")).toEqual(["released"])
    expect(world.stockItem("sku-b")?.settled).toEqual([])
    expect(world.types()).not.toContain(AwaitAny.type)
    expectUntouchedMoney(world)
  })

  it("payment timeout: cancels as paymentTimeout and releases both holds", () => {
    const { world, output } = run({ awaited: "timeout" })
    expect(output).toEqual({ ok: false, error: { tag: "PaymentTimeout" } })
    expect(cancelledWith(world.order(o1))).toEqual({ reason: "paymentTimeout", from: "reserved" })
    expect([settled(world, "sku-a"), settled(world, "sku-b")]).toEqual([["released"], ["released"]])
    expectUntouchedMoney(world)
  })

  it("customer cancel: cancels as customer", () => {
    const { world, output } = run({ awaited: { signal: "order.cancelled" } })
    expect(output).toEqual({ ok: false, error: { tag: "CancelledByCustomer" } })
    expect(cancelledWith(world.order(o1))).toEqual({ reason: "customer", from: "reserved" })
    expectUntouchedMoney(world)
  })

  it.each([[undefined], [null], ["auth-1"], [{}], [{ authorizationId: 7 }], [{ authorizationId: "" }]])(
    "an authorization payload of %j is invalid: cancels as paymentFailed without capturing",
    (payload) => {
      const { world, output } = run({ awaited: { signal: "payment.authorized", payload } })
      expect(output).toEqual({ ok: false, error: { tag: "InvalidAuthorization" } })
      expect(cancelledWith(world.order(o1))).toEqual({ reason: "paymentFailed", from: "reserved" })
      expect(world.types()).not.toContain(CapturePayment.type)
      expectUntouchedMoney(world)
    },
  )

  it("declined capture: cancels as paymentFailed and refunds nothing, because nothing was charged", () => {
    const { world, output } = run({ capture: "declined" })
    expect(output).toEqual({ ok: false, error: { tag: "PaymentDeclined" } })
    expect(cancelledWith(world.order(o1))).toEqual({ reason: "paymentFailed", from: "reserved" })
    expectUntouchedMoney(world)
  })

  it("a capture with no answer that charged nothing: voids the authorization, cancels as paymentFailed and reports Unavailable", () => {
    const { world, output } = run({ capture: "unavailable" })
    expect(output).toMatchObject({ ok: false, error: { tag: "Unavailable", requestType: "payments/Capture" } })
    expect(cancelledWith(world.order(o1))).toEqual({ reason: "paymentFailed", from: "reserved" })
    expect(world.types()).toContain(VoidAuthorization.type)
    expectUntouchedMoney(world)
  })
})

describe("checkout: a capture with no answer may have charged", () => {
  it("the charge is refunded: the order ends cancelled with nothing left charged", () => {
    const { world, output } = run({ capture: "unavailableCharged" })
    expect(output).toMatchObject({ ok: false, error: { tag: "Unavailable", requestType: "payments/Capture" } })
    expect(cancelledWith(world.order(o1))).toEqual({ reason: "paymentFailed", from: "reserved" })
    expect(world.charges).toHaveLength(1)
    expect(world.refunds).toEqual(["charge-1"])
    expect(world.activeHolds()).toEqual([])
  })

  it("the authorization is voided before the order is cancelled", () => {
    const { world } = run({ capture: "unavailableCharged" })
    const afterCapture = world.types().slice(world.types().indexOf(CapturePayment.type) + 1)
    expect(afterCapture.indexOf(VoidAuthorization.type)).toBeGreaterThanOrEqual(0)
    expect(afterCapture.indexOf(VoidAuthorization.type)).toBeLessThan(afterCapture.indexOf("orders/Save"))
  })

  it("keeps trying to void while the provider is unavailable, sleeping between attempts", () => {
    const { world, output } = run({ capture: "unavailableCharged", voidsWithoutAnswer: 3 })
    expect(output).toMatchObject({ ok: false, error: { tag: "Unavailable" } })
    expect(world.types().filter((type) => type === VoidAuthorization.type).length).toBeGreaterThanOrEqual(4)
    expect(world.refunds).toEqual(["charge-1"])
    expect(cancelledWith(world.order(o1))).toEqual({ reason: "paymentFailed", from: "reserved" })
  })
})

describe("checkout: failure after capture", () => {
  it("refunds the charge and releases the holds when the order cannot be marked paid", () => {
    const { world, output } = run({ onCapture: (current) => current.putOrder(cancelledFromReserved) })
    expect(output).toMatchObject({ ok: false, error: { tag: "InvalidTransition", from: "cancelled", command: "MarkPaid" } })
    expect(world.charges).toHaveLength(1)
    expect(world.refunds).toEqual(["charge-1"])
    expect(world.activeHolds()).toEqual([])
    expect([settled(world, "sku-a"), settled(world, "sku-b")]).toEqual([["released"], ["released"]])
    expect(world.order(o1)?.status).toBe("cancelled")
  })
})

describe("checkout: transient storage failures are retried", () => {
  const baseline = run()
  const storageRequests = baseline.world.requests.filter((request) => /^(orders|inventory)\//.test(request.type)).length

  it.each<Blip>(["notApplied", "applied"])(
    "a single %s blip at any storage step does not change the outcome",
    (blip) => {
      expect(storageRequests).toBeGreaterThan(10)
      const outcomes = Array.from({ length: storageRequests }, (_, index) => {
        const { world, output } = run({ blips: new Map([[index, blip]]) })
        return { index, output, order: world.order(o1)?.status, charges: world.charges.length, active: world.activeHolds().length }
      })
      expect(outcomes.filter((outcome) => outcome.output.ok !== true || outcome.order !== "paid")).toEqual([])
      expect(outcomes.every((outcome) => outcome.charges === 1 && outcome.active === 0)).toBe(true)
    },
  )

  it("sleeps with backoff between attempts", () => {
    const { world } = run({ blips: new Map<number, Blip>([[0, "notApplied"], [1, "notApplied"]]) })
    expect(world.types().slice(0, 7)).toEqual([
      "orders/Load",
      "framework/Now",
      "framework/SleepUntil",
      "orders/Load",
      "framework/Now",
      "framework/SleepUntil",
      "orders/Load",
    ])
  })
})

describe("checkout: replay", () => {
  it.each<[string, WorldOptions]>([
    ["a paid order", {}],
    ["a payment timeout", { awaited: "timeout" }],
    ["a failure after capture", { onCapture: (world) => world.putOrder(cancelledFromReserved) }],
    ["a retried storage step", { blips: new Map<number, Blip>([[3, "applied"]]) }],
  ])("the history of %s replays to done with the same output", (_name, options) => {
    const { output, history } = run(options)
    expect(replay(checkout, { orderId: o1 }, history)).toEqual({ tag: "done", output })
  })

  it("a history cut short asks for the next request", () => {
    const { history } = run()
    const next = replay(checkout, { orderId: o1 }, history.slice(0, 3))
    expect(next).toMatchObject({ tag: "next", path: "3" })
  })
})

describe("checkout: types", () => {
  const hold: Hold = { holdId: holdId("h-1"), orderId: o1, quantity: quantity(1) }
  const payload = { orderId: o1, authorizationId: "auth-1", amountCents: cents(100) }

  it("cannot capture without ReservedHolds", () => {
    // @ts-expect-error `holds` is required
    expect(CapturePayment.make(payload).type).toBe("payments/Capture")
    // @ts-expect-error an empty list is not a NonEmptyArray
    expect(CapturePayment.make({ ...payload, holds: [] }).type).toBe("payments/Capture")
    // @ts-expect-error a plain Hold is not a ReservedHold
    expect(CapturePayment.make({ ...payload, holds: [hold] }).type).toBe("payments/Capture")
  })
})
