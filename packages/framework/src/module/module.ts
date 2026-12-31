import type { Workflow } from "../core/index.pure.ts"
import type { Database } from "../db/database.ts"
import type { Route } from "../http/route.ts"
import type { Tool } from "../mcp/tool.ts"
import type { Handlers, Schedule, WorkflowStore } from "../runtime/index.ts"
import type { ConsumerDefinition } from "./consumers.ts"

/** What a module's handler factory may use. */
export type ModuleContext = { readonly workflowStore: WorkflowStore }

/** What a module's `db` handler factory may use: also the application's database. */
export type DbModuleContext = ModuleContext & { readonly database: Database }

/** A module's request handlers, one factory per driver it supports. */
export type ModuleHandlers = {
  readonly memory?: (context: ModuleContext) => Handlers
  readonly db?: (context: DbModuleContext) => Handlers
}

/** What a feature module contributes to an application. Everything but the name is optional. */
export type ModuleDefinition = {
  /** Unique among the modules of a backend. */
  readonly name: string
  /** Every workflow the module defines that the runtime should know: workers run the durable ones; the dashboard and the debugging CLI list all. */
  readonly workflows?: readonly Workflow[]
  /** The cron schedules the scheduler runs. */
  readonly schedules?: readonly Schedule[]
  /** Carries out the module's requests. */
  readonly handlers?: ModuleHandlers
  /** HTTP routes. */
  readonly routes?: readonly Route[]
  /** MCP tools. */
  readonly tools?: readonly Tool[]
  /** Message streams the module consumes. */
  readonly consumers?: readonly ConsumerDefinition[]
}

/** A module with every part filled in, as `defineModule` returns it. */
export type Module = Required<ModuleDefinition> & { readonly handlers: ModuleHandlers }

/** Declares a feature module. Parts left out are empty. */
export const defineModule = (definition: ModuleDefinition): Module => ({
  name: definition.name,
  workflows: definition.workflows ?? [],
  schedules: definition.schedules ?? [],
  handlers: definition.handlers ?? {},
  routes: definition.routes ?? [],
  tools: definition.tools ?? [],
  consumers: definition.consumers ?? [],
})
