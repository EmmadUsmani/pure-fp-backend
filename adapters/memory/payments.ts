import { ChargeId, type Cents, type IdempotencyKey, type OrderId } from "../../core/brand.ts"
import { CapturePayment, RefundPayment, VoidAuthorization } from "../../core/payments/index.ts"
import { err, ok } from "../../core/result.ts"
import { combineHandlers, handler, type Handlers } from "../../app/runtime/handler.ts"

export type MemoryCharge = {
  readonly chargeId: ChargeId
  readonly authorizationId: string
  readonly amountCents: Cents
  readonly idempotencyKey: IdempotencyKey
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
 * A fake payment provider. A capture repeated with the same idempotency key returns the first charge and charges
 * nothing more; voiding an authorization refunds every charge made against it, once.
 */
export const memoryPaymentProvider = ({ approveUnknown = false }: MemoryPaymentOptions = {}): MemoryPaymentProvider => {
  const authorizations = new Map<string, { readonly orderId: OrderId; declined: boolean }>()
  const charges = new Map<IdempotencyKey, MemoryCharge>()
  const refunded = new Set<ChargeId>()

  const voided = new Set<string>()

  const isDeclined = (authorizationId: string): boolean => {
    if (voided.has(authorizationId)) return true
    const authorization = authorizations.get(authorizationId)
    return authorization === undefined ? !approveUnknown || authorizationId.startsWith("decline") : authorization.declined
  }

  const newChargeId = (): ChargeId => {
    const chargeId = ChargeId(`charge-${charges.size + 1}`)
    if (!chargeId.ok) throw new Error("a generated charge id is never empty")
    return chargeId.value
  }

  return {
    handlers: combineHandlers(
      handler(CapturePayment, async ({ authorizationId, amountCents }, { idempotencyKey }) => {
        const earlier = charges.get(idempotencyKey)
        if (earlier !== undefined) return ok({ chargeId: earlier.chargeId })
        if (isDeclined(authorizationId)) return err({ tag: "PaymentDeclined" })
        const charge = { chargeId: newChargeId(), authorizationId, amountCents, idempotencyKey }
        charges.set(idempotencyKey, charge)
        return ok({ chargeId: charge.chargeId })
      }),
      handler(RefundPayment, async ({ chargeId }) => {
        refunded.add(chargeId)
        return ok(undefined)
      }),
      handler(VoidAuthorization, async ({ authorizationId }) => {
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
    charges: () => [...charges.values()],
    refunds: () => [...refunded],
  }
}
