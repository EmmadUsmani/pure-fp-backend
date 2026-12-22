import { checkoutHandlers, inspectHandlers } from "../../adapters/runtime/index.ts"
import { combineHandlers, type Handlers } from "@pure-fp-backend/framework/runtime"
import { createBackend, type Backend } from "./backend.ts"
import type { AppConfig } from "./config.ts"

/**
 * What every interface runs its workflows against: the backend's stores, payments and maintenance, plus starting
 * and signalling the checkout and inspecting a workflow, which go through the workflow store.
 */
export const appHandlers = ({ handlers, workflowStore }: Pick<Backend, "handlers" | "workflowStore">): Handlers =>
  combineHandlers(handlers, checkoutHandlers(workflowStore), inspectHandlers(workflowStore))

export type OpenedHandlers = { readonly handlers: Handlers; readonly close: () => Promise<void> }

/**
 * For the interfaces that run in their own process, the CLI and the stdio MCP server: Postgres when
 * `DATABASE_URL` is set, one process's memory otherwise. The same handlers the HTTP app gets.
 */
export const openHandlers = (environment: Readonly<Record<string, string | undefined>>): OpenedHandlers => {
  const databaseUrl = environment["DATABASE_URL"]
  const config: Pick<AppConfig, "databaseUrl"> = databaseUrl === undefined || databaseUrl === "" ? {} : { databaseUrl }
  const backend = createBackend(config)
  return { handlers: appHandlers(backend), close: () => backend.close() }
}
