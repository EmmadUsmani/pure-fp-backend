import { orderRoutes } from "./orders.ts"
import { paymentRoutes } from "./payments.ts"
import { workflowRoutes } from "./workflows.ts"

export { orderRoutes, paymentRoutes, workflowRoutes }

/** Every route of the application. */
export const routes = [...orderRoutes, ...paymentRoutes, ...workflowRoutes]
