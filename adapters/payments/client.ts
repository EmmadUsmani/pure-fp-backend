import type { IdempotencyKey, PayloadOf } from "@pure-fp-backend/framework"
import type { Cents, ChargeId, OrderId } from "../../core/brand.ts"
import type { CapturePayment, RefundPayment, VoidAuthorization } from "../../core/payments/index.ts"
import type { HandlerContext } from "@pure-fp-backend/framework/runtime"

/**
 * What our requests become on the wire to the payment provider. The provider is an external system: the only thing
 * it knows about a call is what is in it, so a provider call that omits `idempotencyKey` is never deduplicated.
 */
export type ProviderCaptureCall = {
  readonly authorizationId: string
  readonly amountCents: Cents
  readonly orderId: OrderId
  readonly idempotencyKey?: IdempotencyKey
}

export type ProviderVoidCall = { readonly authorizationId: string }

export type ProviderRefundCall = { readonly chargeId: ChargeId }

/** The part of the runtime's `HandlerContext` the provider calls are built from. */
export type ProviderCallContext = Pick<HandlerContext, "idempotencyKey">

export const captureCall = (
  { authorizationId, amountCents, orderId }: PayloadOf<ReturnType<typeof CapturePayment.make>>,
  { idempotencyKey }: ProviderCallContext,
): ProviderCaptureCall => ({ authorizationId, amountCents, orderId, idempotencyKey })

export const voidCall = ({ authorizationId }: PayloadOf<ReturnType<typeof VoidAuthorization.make>>): ProviderVoidCall => ({
  authorizationId,
})

export const refundCall = ({ chargeId }: PayloadOf<ReturnType<typeof RefundPayment.make>>): ProviderRefundCall => ({
  chargeId,
})
