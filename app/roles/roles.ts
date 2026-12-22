import { checkoutHandlers, inspectHandlers } from "../../adapters/runtime/index.ts"
import { routes } from "../../http/index.ts"
import { createApp, type App } from "../http/index.ts"
import { createRelay, type Relay } from "../relay/index.ts"
import { combineHandlers, createScheduler, createWorker, type DurableWorker, type Scheduler, type WorkerOptions } from "../runtime/index.ts"
import type { Backend } from "./backend.ts"
import type { StockSeed } from "./config.ts"
import { durableWorkflows, schedules } from "./durable.ts"
import { seedStock } from "./seedStock.ts"

/** The HTTP application: routes run as ephemeral workflows, and reach the durable ones through the workflow store. */
export const createWebApp = async (backend: Backend, { seed = [] }: { readonly seed?: readonly StockSeed[] } = {}): Promise<App> => {
  const handlers = combineHandlers(backend.handlers, checkoutHandlers(backend.workflowStore), inspectHandlers(backend.workflowStore))
  await seedStock(handlers, seed)
  return createApp(routes, { handlers })
}

/** Runs the durable workflows (the checkout and the maintenance job) from the workflow store. */
export const createDurableWorker = (backend: Backend, options: Partial<WorkerOptions> = {}): DurableWorker =>
  createWorker({ workflows: durableWorkflows, store: backend.workflowStore, handlers: backend.handlers, ...options })

/** Starts the instance of each cron tick as it comes due. */
export const createCronScheduler = (backend: Backend): Scheduler => createScheduler({ store: backend.workflowStore, schedules })

/** Publishes the outbox; undefined for a backend without one. */
export const createOutboxRelay = ({ outbox }: Backend): Relay | undefined =>
  outbox === undefined ? undefined : createRelay({ database: outbox.database, bus: outbox.bus, url: outbox.url })
