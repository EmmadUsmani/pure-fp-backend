import { inspectWorkflow, type Workflow } from "@pure-fp-backend/framework"
import { modules } from "../modules.ts"

/** Every workflow the app runs, durable and ephemeral. The one list the CLI resolves an instance's name and version against. */
export const workflows: readonly Workflow<never, unknown>[] = [...modules.flatMap((module) => module.workflows), inspectWorkflow]
