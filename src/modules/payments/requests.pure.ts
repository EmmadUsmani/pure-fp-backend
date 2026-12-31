import { defineRequest } from "@pure-fp-backend/framework"
import type { Cents, ChargeId, OrderId } from "../../shared/brand.pure.ts"
import type { ReservedHold } from "../inventory/index.pure.ts"
import type { NonEmptyArray } from "../../shared/collections.pure.ts"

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

/**
 * Refunds any charge made against the authorization and voids it, so it can never be captured again. Idempotent:
 * voiding an authorization that has no charge, or is already void, succeeds. This is how a capture that got no
 * answer is reconciled, because the provider may have charged before the answer was lost.
 */
export const VoidAuthorization = defineRequest<{ readonly authorizationId: string }, never, void>()(
  "payments/VoidAuthorization",
)
