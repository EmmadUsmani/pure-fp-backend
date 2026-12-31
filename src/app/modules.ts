import type { Module } from "@pure-fp-backend/framework/module"
import { checkoutModule } from "../modules/checkout/index.ts"
import { inventoryModule } from "../modules/inventory/index.ts"
import { liveModule } from "../modules/live/index.ts"
import { maintenanceModule } from "../modules/maintenance/index.ts"
import { ordersModule } from "../modules/orders/index.ts"
import { paymentsModule } from "../modules/payments/index.ts"

/** Every feature module of the example app. */
export const modules: readonly Module[] = [ordersModule, inventoryModule, paymentsModule, checkoutModule, liveModule, maintenanceModule]
