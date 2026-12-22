import type { App } from "@pure-fp-backend/framework/http"
import { parseConfig } from "../../../app/roles/index.ts"
import type { Order } from "../../../core/orders/index.ts"

export const lines = [
  { sku: "sku-a", quantity: 2, unitPriceCents: 500 },
  { sku: "sku-b", quantity: 1, unitPriceCents: 250 },
]

/** The seed `PFB_SEED_STOCK` would give: `sku-a=5,sku-b=5`. */
export const seedFor = (stock: string) => {
  const config = parseConfig([], { PFB_SEED_STOCK: stock })
  if (!config.ok) throw new Error(config.error)
  return config.value.seedStock
}

export type Inspected = {
  readonly status: string
  readonly waitingForSignals?: readonly string[]
  readonly output?: { readonly ok: boolean; readonly error?: { readonly tag: string } }
  readonly steps: readonly { readonly type: string; readonly items?: readonly string[] }[]
}

/** A client for the HTTP application, answering with parsed JSON. */
export const client = (app: Pick<App, "fetch">) => {
  const send = (method: string, path: string, body?: unknown) =>
    app.fetch(
      new Request(`http://localhost${path}`, {
        method,
        ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
      }),
    )
  return {
    send,
    place: async (): Promise<Order> => (await (await send("POST", "/orders", { lines })).json()) as Order,
    order: async (id: string) => (await (await send("GET", `/orders/${id}`)).json()) as Order & { readonly chargeId?: string },
    checkout: async (id: string) => (await (await send("GET", `/workflows/checkout:${id}`)).json()) as Inspected,
    authorize: (orderId: string, authorizationId = "auth-1") => send("POST", "/payments/webhook", { orderId, authorizationId }),
  }
}

/** Polls until `check` finds something, for the background loops `startApp` runs. */
export const waitFor = async <A>(check: () => Promise<A | undefined>, attempts = 100): Promise<A> => {
  const found = await check()
  if (found !== undefined) return found
  if (attempts <= 1) throw new Error("timed out waiting")
  await new Promise((resolve) => setTimeout(resolve, 50))
  return waitFor(check, attempts - 1)
}
