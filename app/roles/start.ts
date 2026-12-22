import type { Backend } from "./backend.ts"
import { createBackend } from "./backend.ts"
import type { AppConfig, Role } from "./config.ts"
import { createCartConsumer, createCronScheduler, createDurableWorker, createOutboxRelay, createWarehouseConsumer, createWebApp } from "./roles.ts"

export type RunningApp = {
  /** The port the `web` role listens on, if this process runs it. */
  readonly webPort?: number
  /** Stops the loops and the server, then closes the databases. */
  stop(): Promise<void>
}

type Stoppable = { readonly stop: () => Promise<void>; readonly webPort?: number }

type SingleRole = Exclude<Role, "all">

type Starter = (backend: Backend, config: AppConfig) => Promise<Stoppable | undefined>

const log = (role: SingleRole, message: string): void => console.log(`[${role}] ${message}`)

const starters: Readonly<Record<SingleRole, Starter>> = {
  web: async (backend, config) => {
    const server = await (await createWebApp(backend, { seed: config.seedStock })).listen(config.port)
    log("web", `listening on http://localhost:${server.port}`)
    return { stop: () => server.close(), webPort: server.port }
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

const rolesOf = (role: Role): readonly SingleRole[] => (role === "all" ? ["web", "worker", "relay", "scheduler", "consumer"] : [role])

/** Starts the configured role, or every role the backend supports for `all`, and returns the handle that stops them. */
export const startApp = async (config: AppConfig): Promise<RunningApp> => {
  const backend = createBackend(config)
  const started: Stoppable[] = []
  const stop = async (): Promise<void> => {
    for (const running of started.toReversed()) await running.stop()
    await backend.close()
  }
  try {
    for (const role of rolesOf(config.role)) {
      const running = await starters[role](backend, config)
      if (running !== undefined) started.push(running)
    }
  } catch (thrown) {
    await stop()
    throw thrown
  }
  const webPort = started.find((running) => running.webPort !== undefined)?.webPort
  return { ...(webPort === undefined ? {} : { webPort }), stop }
}
