import { inspectWorkflow, type Workflow } from "@pure-fp-backend/framework"
import { checkout, cancelOrder, placeOrder, paymentAuthorized } from "../../modules/checkout/index.pure.ts"
import { cleanupProcessedRequests } from "../../modules/maintenance/index.pure.ts"
import { getOrder } from "../../modules/orders/index.pure.ts"

/** Every workflow the app runs, durable and ephemeral. The one list the CLI resolves an instance's name and version against. */
export const workflows: readonly Workflow<never, unknown>[] = [
  checkout,
  cleanupProcessedRequests,
  placeOrder,
  getOrder,
  cancelOrder,
  paymentAuthorized,
  inspectWorkflow,
]
