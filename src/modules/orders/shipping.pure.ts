import { defineWorkflow } from "@pure-fp-backend/framework"
import type { OrderId, ShipmentId } from "../../shared/brand.pure.ts"
import { handleOrderCommand } from "./workflows.pure.ts"

/**
 * Records that the warehouse dispatched the order's shipment. Repeating it with the same shipment changes
 * nothing, so a redelivered message is harmless; marking an order that is not paid is an `InvalidTransition`.
 */
export const markShipped = defineWorkflow(
  { name: "orders.markShipped" },
  (input: { readonly orderId: OrderId; readonly shipmentId: ShipmentId }) =>
    handleOrderCommand(input.orderId, { type: "MarkShipped", shipmentId: input.shipmentId }),
)
