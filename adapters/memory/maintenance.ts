import { ok } from "@pure-fp-backend/framework"
import { CleanupProcessedRequests } from "../../core/maintenance/index.ts"
import { handler, type Handlers } from "@pure-fp-backend/framework/runtime"

/** In memory nothing records handled requests, so there is nothing to clean up. */
export const memoryMaintenance = (): Handlers => handler(CleanupProcessedRequests, async () => ok(0))
