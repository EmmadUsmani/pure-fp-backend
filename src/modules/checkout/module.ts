import { defineModule } from "@pure-fp-backend/framework/module"
import { cartCheckedOut } from "./cart.ts"
import { checkoutRoutes } from "./http.ts"
import { checkoutTools } from "./mcp.ts"
import { checkoutHandlers } from "./runtime.ts"
import { cancelOrder, checkout, paymentAuthorized, placeOrder } from "./workflows.pure.ts"

export const checkoutModule = defineModule({
  name: "checkout",
  workflows: [checkout, placeOrder, cancelOrder, paymentAuthorized],
  // Starting and signalling a checkout go through the workflow store, whichever the driver.
  handlers: {
    memory: ({ workflowStore }) => checkoutHandlers(workflowStore),
    db: ({ workflowStore }) => checkoutHandlers(workflowStore),
  },
  routes: checkoutRoutes,
  tools: checkoutTools,
  consumers: [cartCheckedOut],
})
