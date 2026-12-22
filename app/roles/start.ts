import { bearerTokenAuthorizer, createMcpServer } from "@pure-fp-backend/framework/mcp"
import { serveHttp } from "../../mcp/http.ts"
import { tools } from "../../mcp/tools.ts"
import type { Backend } from "./backend.ts"
import { createBackend } from "./backend.ts"
import { defaultMcpHost, defaultMcpPort, type AppConfig, type Role } from "./config.ts"
import { appHandlers } from "./handlers.ts"
import { createCartConsumer, createCronScheduler, createDurableWorker, createOutboxRelay, createWarehouseConsumer, createWebApp } from "./roles.ts"

export type RunningApp = {
  /** The port the `web` role listens on, if this process runs it. */
  readonly webPort?: number
  /** The port the `mcp` role listens on, if this process runs it. */
  readonly mcpPort?: number
  /** Stops the loops and the server, then closes the databases. */
  stop(): Promise<void>
}

type Stoppable = { readonly stop: () => Promise<void>; readonly webPort?: number; readonly mcpPort?: number }

type SingleRole = Exclude<Role, "all">

type Starter = (backend: Backend, config: AppConfig) => Promise<Stoppable | undefined>

const log = (role: SingleRole, message: string): void => console.log(`[${role}] ${message}`)

const starters: Readonly<Record<SingleRole, Starter>> = {
  web: async (backend, config) => {
    const app = await createWebApp(backend, {
      seed: config.seedStock,
      dashboard: { revealPayloads: config.revealDashboardPayloads === true },
    })
    try {
      const server = await app.listen(config.port)
      log("web", `listening on http://localhost:${server.port}, live order status at ws://localhost:${server.port}/orders/live, workflow dashboard at http://localhost:${server.port}/dashboard`)
      return {
        stop: async () => {
          await server.close()
          await app.close()
        },
        webPort: server.port,
      }
    } catch (thrown) {
      await app.close()
      throw thrown
    }
  },
  mcp: async (backend, config) => {
    const handlers = appHandlers(backend)
    const authorize = bearerTokenAuthorizer(config.mcpWriteToken)
    const host = config.mcpHost ?? defaultMcpHost
    const endpoint = await serveHttp(config.mcpPort ?? defaultMcpPort, () => createMcpServer({ tools, handlers, authorize }), host)
    log("mcp", `MCP over Streamable HTTP on http://${host}:${endpoint.port}/mcp`)
    return { stop: endpoint.close, mcpPort: endpoint.port }
  },
  worker: async (backend) => {
    const worker = createDurableWorker(backend)
    await worker.start()
    log("worker", "running durable workflows")
    return worker
  },
  relay: async (backend) => {
    const relay = createOutboxRelay(backend)
    if (relay === undefined) return undefined
    void relay.start()
    log("relay", "publishing the outbox")
    return relay
  },
  consumer: async (backend, config) => {
    const started: Stoppable[] = []
    const stopAll = async (): Promise<void> => {
      for (const running of started.toReversed()) await running.stop()
    }
    try {
      if (config.kafkaBrokers !== undefined) {
        const carts = createCartConsumer(backend, { brokers: config.kafkaBrokers, log: (message) => log("consumer", message) })
        await carts.start()
        started.push(carts)
        log("consumer", "placing an order for each cart.checked_out event")
      }
      if (config.rabbitUrl !== undefined) {
        const shipments = createWarehouseConsumer(backend, { url: config.rabbitUrl, log: (message) => log("consumer", message) })
        await shipments.start()
        started.push(shipments)
        log("consumer", "marking an order shipped for each warehouse ShipmentDispatched event")
      }
    } catch (thrown) {
      await stopAll()
      throw thrown
    }
    return started.length === 0 ? undefined : { stop: stopAll }
  },
  scheduler: async (backend) => {
    const scheduler = createCronScheduler(backend)
    await scheduler.start()
    log("scheduler", "running cron schedules")
    return scheduler
  },
}

/** `all` is every role the backend supports: the MCP server joins it in memory mode, where a separate process would see nothing. */
const rolesOf = ({ role, databaseUrl }: AppConfig): readonly SingleRole[] =>
  role === "all" ? ["web", "worker", "relay", "scheduler", "consumer", ...(databaseUrl === undefined ? (["mcp"] as const) : [])] : [role]

/** Starts the configured role, or every role the backend supports for `all`, and returns the handle that stops them. */
export const startApp = async (config: AppConfig): Promise<RunningApp> => {
  const backend = createBackend(config)
  const started: Stoppable[] = []
  const stop = async (): Promise<void> => {
    for (const running of started.toReversed()) await running.stop()
    await backend.close()
  }
  try {
    for (const role of rolesOf(config)) {
      const running = await starters[role](backend, config)
      if (running !== undefined) started.push(running)
    }
  } catch (thrown) {
    await stop()
    throw thrown
  }
  const webPort = started.find((running) => running.webPort !== undefined)?.webPort
  const mcpPort = started.find((running) => running.mcpPort !== undefined)?.mcpPort
  return { ...(webPort === undefined ? {} : { webPort }), ...(mcpPort === undefined ? {} : { mcpPort }), stop }
}
