import { describe, expect, it } from "vitest"
import { memoryPaymentProvider } from "../../../adapters/memory/index.ts"
import type { Handler, HandlerContext } from "../../../app/runtime/handler.ts"
import type { ReservedHold } from "../../../core/inventory/index.ts"
import { CapturePayment, RefundPayment } from "../../../core/payments/index.ts"
import { stepKey, type PayloadOf, type RequestDefinition } from "../../../core/workflow/index.ts"
import { cents, o1 } from "../../core/orders/fixtures.ts"

const contextAt = (path: string): HandlerContext => ({
  workflowId: "wf",
  path,
  idempotencyKey: stepKey("wf", path),
  signal: new AbortController().signal,
})

const call = <Type extends string, Payload, E, A>(
  provider: ReturnType<typeof memoryPaymentProvider>,
  definition: RequestDefinition<Type, Payload, E, A>,
  payload: Payload,
  path = "0",
) => (provider.handlers[definition.type] as Handler<Payload, E, A>)(payload, contextAt(path))

const hold = { holdId: "o-1:sku-a", orderId: o1, quantity: 1, sku: "sku-a" } as unknown as ReservedHold
const capturePayload = (authorizationId: string): PayloadOf<ReturnType<typeof CapturePayment.make>> => ({
  orderId: o1,
  authorizationId,
  amountCents: cents(1250),
  holds: [hold],
})

describe("memoryPaymentProvider", () => {
  it("implements both payment requests", () => {
    expect(Object.keys(memoryPaymentProvider().handlers).sort()).toEqual(["payments/Capture", "payments/Refund"])
  })

  it("captures an authorized payment and records the charge", async () => {
    const provider = memoryPaymentProvider()
    const authorizationId = provider.authorize(o1)
    expect(await call(provider, CapturePayment, capturePayload(authorizationId))).toEqual({
      ok: true,
      value: { chargeId: "charge-1" },
    })
    expect(provider.charges()).toEqual([
      { chargeId: "charge-1", authorizationId, amountCents: 1250, idempotencyKey: "wf/0" },
    ])
  })

  it("hands out a distinct authorization id each time", () => {
    const provider = memoryPaymentProvider()
    expect(provider.authorize(o1)).not.toBe(provider.authorize(o1))
  })

  it("dedups by idempotency key: the same key returns the same charge and charges once", async () => {
    const provider = memoryPaymentProvider()
    const authorizationId = provider.authorize(o1)
    const first = await call(provider, CapturePayment, capturePayload(authorizationId), "4")
    const again = await call(provider, CapturePayment, capturePayload(authorizationId), "4")
    expect(again).toEqual(first)
    expect(provider.charges()).toHaveLength(1)
  })

  it("a different key is a different charge", async () => {
    const provider = memoryPaymentProvider()
    const authorizationId = provider.authorize(o1)
    await call(provider, CapturePayment, capturePayload(authorizationId), "4")
    await call(provider, CapturePayment, capturePayload(authorizationId), "5")
    expect(provider.charges().map((charge) => charge.chargeId)).toEqual(["charge-1", "charge-2"])
  })

  it("declines a declined authorization and charges nothing", async () => {
    const provider = memoryPaymentProvider()
    const authorizationId = provider.authorize(o1)
    provider.decline(authorizationId)
    expect(await call(provider, CapturePayment, capturePayload(authorizationId))).toEqual({
      ok: false,
      error: { tag: "PaymentDeclined" },
    })
    expect(provider.charges()).toEqual([])
  })

  it("declines an authorization it never issued", async () => {
    const provider = memoryPaymentProvider()
    expect(await call(provider, CapturePayment, capturePayload("auth-unknown"))).toMatchObject({ ok: false })
  })

  it("records a refund once per charge", async () => {
    const provider = memoryPaymentProvider()
    const authorizationId = provider.authorize(o1)
    const captured = await call(provider, CapturePayment, capturePayload(authorizationId))
    if (!captured.ok) throw new Error("fixture: the capture was declined")
    await call(provider, RefundPayment, { chargeId: captured.value.chargeId })
    expect(await call(provider, RefundPayment, { chargeId: captured.value.chargeId })).toEqual({ ok: true, value: undefined })
    expect(provider.refunds()).toEqual(["charge-1"])
  })
})
