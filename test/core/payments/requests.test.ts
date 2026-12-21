import { describe, expect, it } from "vitest"
import type { ReservedHold } from "../../../core/inventory/index.ts"
import { CapturePayment, RefundPayment } from "../../../core/payments/index.ts"
import { cents, chargeId, o1 } from "../orders/fixtures.ts"

describe("payment requests", () => {
  it("have stable type names", () => {
    expect([CapturePayment.type, RefundPayment.type]).toEqual(["payments/Capture", "payments/Refund"])
  })

  it("build plain, serialisable requests", () => {
    const hold = { holdId: "o-1:sku-a", orderId: o1, quantity: 1, sku: "sku-a" } as unknown as ReservedHold
    const requests = [
      CapturePayment.make({ orderId: o1, authorizationId: "auth-1", amountCents: cents(500), holds: [hold] }),
      RefundPayment.make({ chargeId: chargeId("c-1") }),
    ]
    expect(JSON.parse(JSON.stringify(requests))).toEqual(requests)
  })
})
