import { err } from "@pure-fp-backend/framework"
import { orderSnapshot } from "../modules/live/index.pure.ts"
import { cancelOrder } from "../modules/checkout/index.pure.ts"
import type { RuntimeConfig } from "@pure-fp-backend/framework/http"
import { runEphemeral } from "@pure-fp-backend/framework/runtime"
import type { LiveHubOptions } from "../modules/live/index.ts"

/** The hub's two calls into the application, run as ephemeral workflows on the same handlers as the HTTP routes. */
export const liveOperations = (runtime: RuntimeConfig): Pick<LiveHubOptions, "loadOrder" | "runCancel"> => ({
  loadOrder: async (orderId) => {
    const run = await runEphemeral(orderSnapshot, { orderId }, runtime)
    return run.ok ? run.output : err({ tag: "Internal" })
  },
  runCancel: async (orderId, reason) => {
    const run = await runEphemeral(cancelOrder, { orderId, reason }, runtime)
    return run.ok ? run.output : err({ tag: "Internal" })
  },
})
