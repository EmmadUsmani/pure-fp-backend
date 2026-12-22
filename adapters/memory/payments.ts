import { err, ok, type IdempotencyKey } from "@pure-fp-backend/framework"
import { ChargeId, type Cents, type OrderId } from "../../core/brand.ts"
import { CapturePayment, RefundPayment, VoidAuthorization } from "../../core/payments/index.ts"
import { combineHandlers, handler, type Handlers } from "@pure-fp-backend/framework/runtime"
import { captureCall, refundCall, voidCall } from "../payments/client.ts"

export type MemoryCharge = {
  readonly chargeId: ChargeId
  readonly authorizationId: string
  readonly amountCents: Cents
  /** The key the provider was called with; a capture called without one has none. */
  readonly idempotencyKey?: IdempotencyKey | undefined
}

export type MemoryPaymentProvider = {
  readonly handlers: Handlers
  /** Customer-side approval: returns the id the checkout later captures against. */
  authorize(orderId: OrderId): string
  /** The authorization is refused from now on: capturing it is declined. Voiding an authorization does the same, and refunds its charges. */
  decline(authorizationId: string): void
  charges(): readonly MemoryCharge[]
  refunds(): readonly ChargeId[]
}

export type MemoryPaymentOptions = {
  /**
   * Approve an authorization the provider was never told about (a webhook can name any id), unless its id starts with
   * `decline` or it was declined or voided. Without it only authorizations made by `authorize` can be captured.
   */
  readonly approveUnknown?: boolean
}

/**
 * A fake payment provider, behind the calls `adapters/payments/client.ts` builds. It deduplicates the way a real
 * payment API does: only by the idempotency key in the call, so a capture called without one always charges.
 * A capture repeated with the same key returns the first charge; voiding an authorization refunds every charge
 * made against it, once.
 */
export const memoryPaymentProvider = ({ approveUnknown = false }: MemoryPaymentOptions = {}): MemoryPaymentProvider => {
  const authorizations = new Map<string, { readonly orderId: OrderId; declined: boolean }>()
  const charges: MemoryCharge[] = []
  const refunded = new Set<ChargeId>()

  const voided = new Set<string>()

  const isDeclined = (authorizationId: string): boolean => {
    if (voided.has(authorizationId)) return true
    const authorization = authorizations.get(authorizationId)
    return authorization === undefined ? !approveUnknown || authorizationId.startsWith("decline") : authorization.declined
  }

  const newChargeId = (): ChargeId => {
    const chargeId = ChargeId(`charge-${charges.length + 1}`)
    if (!chargeId.ok) throw new Error("a generated charge id is never empty")
    return chargeId.value
  }

  return {
    handlers: combineHandlers(
      handler(CapturePayment, async (payload, context) => {
        const { authorizationId, amountCents, idempotencyKey } = captureCall(payload, context)
        const earlier = idempotencyKey === undefined ? undefined : charges.find((charge) => charge.idempotencyKey === idempotencyKey)
        if (earlier !== undefined) return ok({ chargeId: earlier.chargeId })
        if (isDeclined(authorizationId)) return err({ tag: "PaymentDeclined" })
        const charge = { chargeId: newChargeId(), authorizationId, amountCents, idempotencyKey }
        charges.push(charge)
        return ok({ chargeId: charge.chargeId })
      }),
      handler(RefundPayment, async (payload) => {
        refunded.add(refundCall(payload).chargeId)
        return ok(undefined)
      }),
      handler(VoidAuthorization, async (payload) => {
        const { authorizationId } = voidCall(payload)
        voided.add(authorizationId)
        const authorization = authorizations.get(authorizationId)
        if (authorization !== undefined) authorization.declined = true
        charges.forEach((charge) => {
          if (charge.authorizationId === authorizationId) refunded.add(charge.chargeId)
        })
        return ok(undefined)
      }),
    ),
    authorize: (orderId) => {
      const authorizationId = `auth-${authorizations.size + 1}`
      authorizations.set(authorizationId, { orderId, declined: false })
      return authorizationId
    },
    decline: (authorizationId) => {
      const authorization = authorizations.get(authorizationId)
      if (authorization !== undefined) authorization.declined = true
    },
    charges: () => [...charges],
    refunds: () => [...refunded],
  }
}
