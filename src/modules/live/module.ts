import { defineModule } from "@pure-fp-backend/framework/module"
import { orderSnapshot } from "./workflows.pure.ts"

/** The hub and its socket route hold connections, so the app wires them itself. */
export const liveModule = defineModule({ name: "live", workflows: [orderSnapshot] })
