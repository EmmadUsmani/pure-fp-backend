import { defineModule } from "@pure-fp-backend/framework/module"
import { dbOrderStore } from "./db.ts"
import { orderRoutes } from "./http.ts"
import { orderTools } from "./mcp.ts"
import { memoryOrderStore } from "./memory.ts"
import { markShipped } from "./shipping.pure.ts"
import { warehouseShipments } from "./warehouse.ts"
import { getOrder } from "./workflows.pure.ts"

export const ordersModule = defineModule({
  name: "orders",
  workflows: [getOrder, markShipped],
  handlers: { memory: () => memoryOrderStore().handlers, db: ({ database }) => dbOrderStore(database) },
  routes: orderRoutes,
  tools: orderTools,
  consumers: [warehouseShipments],
})
