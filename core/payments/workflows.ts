import { call, defineWorkflow } from "@pure-fp-backend/framework"
import type { OrderId } from "../brand.ts"
import { SignalCheckout } from "../checkout/requests.ts"

/** The payment provider says the customer approved the payment: wakes the order's checkout, which then captures it. */
export const paymentAuthorized = defineWorkflow(
  { name: "payments.authorized" },
  (input: { readonly orderId: OrderId; readonly authorizationId: string }) =>
    call(
      SignalCheckout.make({
        orderId: input.orderId,
        signal: "payment.authorized",
        payload: { authorizationId: input.authorizationId },
      }),
    ),
)
