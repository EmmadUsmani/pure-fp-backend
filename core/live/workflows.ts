import type { OrderId } from "../brand.ts"
import { LoadOrder } from "../orders/index.ts"
import type { Order } from "../orders/index.ts"
import { err, ok, type Result } from "../result.ts"
import { defineWorkflow, call, type Request, type Unavailable } from "../workflow/index.ts"

export type OrderSnapshot = { readonly order: Order; readonly version: number }

/** The order and the version it is stored at: what a live connection starts from, read the same way `getOrder` reads it. */
export const orderSnapshot = defineWorkflow(
  { name: "orders.snapshot" },
  function* (input: { readonly orderId: OrderId }): Generator<
    Request,
    Result<{ readonly tag: "OrderNotFound" } | Unavailable, OrderSnapshot>,
    unknown
  > {
    const loaded = yield* call(LoadOrder.make({ orderId: input.orderId }))
    if (!loaded.ok) return loaded
    const { order, version } = loaded.value
    return order === undefined ? err({ tag: "OrderNotFound" }) : ok({ order, version })
  },
)
