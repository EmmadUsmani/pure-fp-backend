import { inspectWorkflow, InspectWorkflow, type Workflow } from "../core/index.pure.ts"
import type { Route } from "../http/route.ts"
import type { Tool } from "../mcp/tool.ts"
import { inspectHandlers } from "../runtime/inspect.ts"
import { combineHandlers, type Handlers, type Schedule, type WorkflowStore } from "../runtime/index.ts"
import { dbWorkflowStore } from "../workflow-store/db/index.ts"
import { memoryWorkflowStore } from "../workflow-store/memory/index.ts"
import type { ConsumerDefinition } from "./consumers.ts"
import type { Driver } from "./driver.ts"
import type { Module, ModuleContext } from "./module.ts"

/** Everything the modules contribute, wired to one driver. The app's roles start servers and loops from it. */
export type Backend = {
  readonly modules: readonly Module[]
  readonly driver: Driver
  /** Every module's handlers for the driver, plus the framework's own (`inspectHandlers`). */
  readonly handlers: Handlers
  readonly workflowStore: WorkflowStore
  /** All modules' workflows plus the framework's `inspectWorkflow`. */
  readonly workflows: readonly Workflow[]
  /** Those of `workflows` with durability `"durable"`: what a worker runs. */
  readonly durableWorkflows: readonly Workflow[]
  readonly schedules: readonly Schedule[]
  readonly routes: readonly Route[]
  readonly tools: readonly Tool[]
  readonly consumers: readonly ConsumerDefinition[]
}

/** Who contributed something, for error messages. */
type Owned<T> = { readonly owner: string; readonly key: string; readonly value: T }

/** The first two entries with the same key whose pair `clashes`, if any. */
const firstClash = <T>(
  entries: readonly Owned<T>[],
  clashes: (first: Owned<T>, second: Owned<T>) => boolean = () => true,
): readonly [Owned<T>, Owned<T>] | undefined => {
  for (const [index, second] of entries.entries()) {
    const first = entries.slice(0, index).find((earlier) => earlier.key === second.key && clashes(earlier, second))
    if (first !== undefined) return [first, second]
  }
  return undefined
}

const framework = "the framework"

const describeOwner = (owner: string): string => (owner === framework ? owner : `module "${owner}"`)

const owners = <T>([first, second]: readonly [Owned<T>, Owned<T>]): string =>
  `${describeOwner(first.owner)} and ${describeOwner(second.owner)}`

const checkModuleNames = (modules: readonly Module[]): void => {
  const clash = firstClash(modules.map(({ name }) => ({ owner: name, key: name, value: name })))
  if (clash !== undefined) throw new Error(`Two modules are named "${clash[1].key}".`)
}

/** One module may register several versions of a name side by side; two modules may not share a name. */
const checkWorkflowNames = (modules: readonly Module[]): void => {
  const clash = firstClash(
    [
      { owner: framework, key: inspectWorkflow.name, value: inspectWorkflow },
      ...modules.flatMap(({ name, workflows }) => workflows.map((workflow) => ({ owner: name, key: workflow.name, value: workflow }))),
    ],
    (first, second) => first.owner !== second.owner || first.value.version === second.value.version,
  )
  if (clash === undefined) return
  const [first, second] = clash
  throw new Error(
    first.owner === second.owner
      ? `Module "${first.owner}" lists workflow "${first.key}" version ${second.value.version} twice.`
      : `Workflow "${first.key}" is defined by both ${owners(clash)}.`,
  )
}

/** Paths that differ only in their parameter names match the same requests. */
const checkRoutes = (modules: readonly Module[]): void => {
  const clash = firstClash(
    modules.flatMap(({ name, routes }) =>
      routes.map((route) => ({ owner: name, key: `${route.method} ${route.path.replace(/:[^/]+/g, ":")}`, value: route }))),
  )
  if (clash !== undefined) {
    const { method, path } = clash[1].value
    throw new Error(`Route ${method} ${path} is declared by both ${owners(clash)}.`)
  }
}

/** A schedule's name is its cursor and its instance-id prefix, and a tool's name is what an MCP client calls. */
const checkNamed = (kind: "schedule" | "tool", modules: readonly Module[], named: (module: Module) => readonly { readonly name: string }[]): void => {
  const clash = firstClash(modules.flatMap((module) => named(module).map(({ name }) => ({ owner: module.name, key: name, value: name }))))
  if (clash !== undefined) throw new Error(`The ${kind} "${clash[1].key}" is declared by both ${owners(clash)}.`)
}

const handlersFor = (module: Module, driver: Driver, context: ModuleContext): Handlers => {
  const { memory, db } = module.handlers
  if (memory === undefined && db === undefined) return {}
  if (driver.kind === "memory" && memory !== undefined) return memory(context)
  if (driver.kind === "db" && db !== undefined) return db({ ...context, database: driver.database })
  throw new Error(`Module "${module.name}" has no handlers for the "${driver.kind}" driver.`)
}

const combineModuleHandlers = (modules: readonly Module[], driver: Driver, workflowStore: WorkflowStore): Handlers => {
  const sets = [
    { owner: framework, handlers: inspectHandlers(workflowStore) },
    ...modules.map((module) => ({ owner: module.name, handlers: handlersFor(module, driver, { workflowStore }) })),
  ]
  const clash = firstClash(
    sets.flatMap(({ owner, handlers }) => Object.keys(handlers).map((type) => ({ owner, key: type, value: type }))),
  )
  if (clash !== undefined) {
    const type = clash[1].key
    const framing = type === InspectWorkflow.type ? "; the framework handles it for every backend" : ""
    throw new Error(`Request "${type}" is handled by both ${owners(clash)}${framing}.`)
  }
  return combineHandlers(...sets.map(({ handlers }) => handlers))
}

const storeFor = (driver: Driver): WorkflowStore =>
  driver.kind === "memory" ? memoryWorkflowStore() : dbWorkflowStore(driver.workflowDatabase ?? driver.database)

/**
 * Wires modules to a driver. Each module's handler factory for the driver is called once. `workflowStore` replaces
 * the driver's own (for tests and simulation). Nothing is started and no connection is opened; whoever created the
 * databases closes them.
 *
 * Throws when two modules share a name, a workflow name, a request type, a route, a schedule name or a tool name, or when a module that declares
 * handlers has none for the driver.
 */
export const createBackend = ({
  modules,
  driver,
  workflowStore = storeFor(driver),
}: {
  readonly modules: readonly Module[]
  readonly driver: Driver
  readonly workflowStore?: WorkflowStore
}): Backend => {
  checkModuleNames(modules)
  checkWorkflowNames(modules)
  checkRoutes(modules)
  checkNamed("schedule", modules, ({ schedules }) => schedules)
  checkNamed("tool", modules, ({ tools }) => tools)
  const workflows = [...modules.flatMap((module) => module.workflows), inspectWorkflow as Workflow]
  return {
    modules,
    driver,
    handlers: combineModuleHandlers(modules, driver, workflowStore),
    workflowStore,
    workflows,
    durableWorkflows: workflows.filter(({ durability }) => durability === "durable"),
    schedules: modules.flatMap((module) => module.schedules),
    routes: modules.flatMap((module) => module.routes),
    tools: modules.flatMap((module) => module.tools),
    consumers: modules.flatMap((module) => module.consumers),
  }
}
