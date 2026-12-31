import { defineRequest } from "@pure-fp-backend/framework"
import type { OrderId } from "../../shared/brand.pure.ts"

/** The signals the checkout waits for. */
export type CheckoutSignal = "payment.authorized" | "order.cancelled"

/**
 * Makes sure the durable checkout of the order is running. Idempotent: the adapter creates the instance
 * `checkout:<orderId>` once, however often the request is repeated.
 */
export const StartCheckout = defineRequest<{ readonly orderId: OrderId }, never, { readonly workflowId: string }>()(
  "checkout/Start",
)

/** Tells the order's running checkout that something happened. A signal for a checkout that does not exist is dropped. */
export const SignalCheckout = defineRequest<
  { readonly orderId: OrderId; readonly signal: CheckoutSignal; readonly payload: unknown },
  never,
  void
>()("checkout/Signal")
