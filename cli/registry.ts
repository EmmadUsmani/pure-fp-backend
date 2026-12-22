import type { Workflow } from "@pure-fp-backend/framework"
import { checkout } from "../core/checkout/index.ts"
import { inspectWorkflow } from "../core/checkout/inspect.ts"
import { cleanupProcessedRequests } from "../core/maintenance/workflows.ts"
import { cancelOrder, getOrder, placeOrder } from "../core/orders/index.ts"
import { paymentAuthorized } from "../core/payments/workflows.ts"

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
