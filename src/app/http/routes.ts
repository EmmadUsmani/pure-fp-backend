import { checkoutRoutes } from "../../modules/checkout/index.ts"
import { orderRoutes } from "../../modules/orders/index.ts"
import { workflowRoutes } from "./workflows.ts"

/** Every route of the application. */
export const routes = [...orderRoutes, ...checkoutRoutes, ...workflowRoutes]
