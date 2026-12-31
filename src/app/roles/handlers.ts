import type { Handlers } from "@pure-fp-backend/framework/runtime"
import { openBackend } from "./backend.ts"
import type { AppConfig } from "./config.ts"

export type OpenedHandlers = { readonly handlers: Handlers; readonly close: () => Promise<void> }

/**
 * For the interfaces that run in their own process, the CLI and the stdio MCP server: Postgres when
 * `DATABASE_URL` is set, one process's memory otherwise. The same handlers the HTTP app gets.
 */
export const openHandlers = (environment: Readonly<Record<string, string | undefined>>): OpenedHandlers => {
  const databaseUrl = environment["DATABASE_URL"]
  const config: Pick<AppConfig, "databaseUrl"> = databaseUrl === undefined || databaseUrl === "" ? {} : { databaseUrl }
  const backend = openBackend(config)
  return { handlers: backend.handlers, close: () => backend.close() }
}
