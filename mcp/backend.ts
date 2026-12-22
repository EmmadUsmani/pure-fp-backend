import { checkoutHandlers, inspectHandlers } from "../adapters/runtime/index.ts"
import { memoryBackend, pgBackend } from "../app/roles/backend.ts"
import { combineHandlers, type Handlers } from "../app/runtime/index.ts"

export type OpenedHandlers = { readonly handlers: Handlers; readonly close: () => Promise<void> }

/**
 * What every interface of the example app runs its workflows against: Postgres when `DATABASE_URL` is
 * set, one process's memory otherwise. The same handlers the HTTP app gets.
 */
export const openHandlers = (environment: Readonly<Record<string, string | undefined>>): OpenedHandlers => {
  const databaseUrl = environment.DATABASE_URL
  const backend = databaseUrl === undefined || databaseUrl === "" ? memoryBackend() : pgBackend({ databaseUrl })
  return {
    handlers: combineHandlers(backend.handlers, checkoutHandlers(backend.workflowStore), inspectHandlers(backend.workflowStore)),
    close: () => backend.close(),
  }
}
