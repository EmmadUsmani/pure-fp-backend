import type { Cents, ChargeId, OrderId } from "../brand.ts"
import type { ReservedHold } from "../inventory/index.ts"
import type { NonEmptyArray } from "../orders/index.ts"
import { defineRequest } from "../workflow/index.ts"

export type PaymentDeclined = { readonly tag: "PaymentDeclined" }

/**
 * Charges a previously authorized payment. The runtime's idempotency key makes a retry charge once.
 * `holds` is the capability that makes "reserve before capture" a type-level rule: a payload cannot be built
 * without the `ReservedHold`s that only `reserveStock` returns.
 */
export const CapturePayment = defineRequest<
  {
    readonly orderId: OrderId
    readonly authorizationId: string
    readonly amountCents: Cents
    readonly holds: NonEmptyArray<ReservedHold>
  },
  PaymentDeclined,
  { readonly chargeId: ChargeId }
>()("payments/Capture")

/** Gives a charge back. Refunding a charge that was already refunded succeeds. */
export const RefundPayment = defineRequest<{ readonly chargeId: ChargeId }, never, void>()("payments/Refund")
