import type { EventBus } from "@pure-fp-backend/framework/relay"
import { chooseFault, injectedFault, type FaultOptions } from "./fault.ts"

/** An event bus whose publishes may reject, with or without the event having been accepted: the relay publishes it again. */
export const faultyEventBus = (bus: EventBus, options: FaultOptions): EventBus => ({
  publish: async (event) => {
    const kind = chooseFault("publish", options)
    if (kind === "rejectBefore" || kind === "rejectAfter") options.onFault?.("publish", kind)
    if (kind === "rejectBefore") throw injectedFault(kind, "publish")
    await bus.publish(event)
    if (kind === "rejectAfter") throw injectedFault(kind, "publish")
  },
})
