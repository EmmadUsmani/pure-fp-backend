import { memoryOrderStore } from "../../modules/orders/index.ts"
import { memoryStockStore } from "../../modules/inventory/index.ts"
import { memoryWorkflowStore, type MemoryWorkflowStore } from "@pure-fp-backend/framework/workflow-store/memory"
import { checkoutHandlers } from "../../modules/checkout/index.ts"
import { createApp } from "@pure-fp-backend/framework/http"
import { combineHandlers, inspectHandlers } from "@pure-fp-backend/framework/runtime"
import { routes } from "./routes.ts"

/** The whole HTTP application on in-memory adapters, with `send` as a tiny client. */
export const setup = () => {
  const orders = memoryOrderStore()
  const workflows = memoryWorkflowStore()
  const app = createApp(routes, {
    handlers: combineHandlers(orders.handlers, memoryStockStore().handlers, checkoutHandlers(workflows), inspectHandlers(workflows)),
  })
  const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    app.fetch(
      new Request(`http://localhost${path}`, {
        method,
        headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    )
  return { app, orders, workflows, send }
}

export const lines = [
  { sku: "sku-a", quantity: 2, unitPriceCents: 500 },
  { sku: "sku-b", quantity: 1, unitPriceCents: 250 },
]

export const json = async (response: Response) => (await response.json()) as { readonly id: string; readonly status: string }

/** The signals still queued for an instance, oldest first. */
export const queuedSignals = (workflows: MemoryWorkflowStore, id: string) => {
  const { instances } = workflows.stored() as {
    readonly instances: readonly { readonly identity: { readonly id: string }; readonly signals: readonly unknown[] }[]
  }
  return instances.find(({ identity }) => identity.id === id)?.signals ?? []
}
