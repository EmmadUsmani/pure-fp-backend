import { err, ok, type Result } from "@pure-fp-backend/framework"
import { parseBrokers } from "@pure-fp-backend/framework/event-bus/kafka"
import { Quantity, Sku } from "../../shared/brand.pure.ts"
import type { StockSeed } from "../../modules/inventory/index.pure.ts"

/** What one process does. `all` runs every role the configured backend supports. */
export type Role = "web" | "worker" | "relay" | "scheduler" | "consumer" | "mcp" | "all"

export const roles: readonly Role[] = ["web", "worker", "relay", "scheduler", "consumer", "mcp", "all"]

export type { StockSeed }

export type AppConfig = {
  readonly role: Role
  /** Port of the `web` role; 0 picks a free one. */
  readonly port: number
  /** Port of the `mcp` role (MCP over Streamable HTTP at `/mcp`); 0 picks a free one. Default `defaultMcpPort`. */
  readonly mcpPort?: number
  /** The interface the `mcp` role listens on. Default `defaultMcpHost`: a container that publishes the port needs `0.0.0.0`. */
  readonly mcpHost?: string
  /** The bearer token that allows the MCP tools that write; without it they are denied. */
  readonly mcpWriteToken?: string
  /** The application's Postgres database. Without it everything runs in memory, in this process. */
  readonly databaseUrl?: string
  /** Where the workflow store lives; defaults to `databaseUrl`. */
  readonly workflowDatabaseUrl?: string
  /** Kafka bootstrap brokers. The relay publishes to Kafka and the `consumer` role consumes from it; without them the relay only logs. */
  readonly kafkaBrokers?: readonly string[]
  /** The RabbitMQ broker. The `consumer` role also consumes the warehouse's shipments from it; without it that consumer does not run. */
  readonly rabbitUrl?: string
  /** Show request payloads, results and recorded errors on the workflow dashboard (`DASHBOARD_REVEAL_PAYLOADS=true`); without it the dashboard shows request types and statuses only. */
  readonly revealDashboardPayloads?: true
  /** Units to stock at start for every SKU that has never been stocked. */
  readonly seedStock: readonly StockSeed[]
}

export const defaultSeedStock = "sku-a=100,sku-b=100"

export const defaultMcpPort = 3001
export const defaultMcpHost = "127.0.0.1"

const roleFlag = "--role="

const parseRole = (argv: readonly string[]): Result<string, Role> => {
  const unexpected = argv.find((argument) => !argument.startsWith(roleFlag))
  if (unexpected !== undefined) return err(`unexpected argument "${unexpected}"; the only option is ${roleFlag}<role>`)
  const role = argv.at(-1)?.slice(roleFlag.length) ?? "all"
  return roles.includes(role as Role) ? ok(role as Role) : err(`unknown role "${role}"; choose one of ${roles.join(", ")}`)
}

const parsePort = (name: string, text: string | undefined, fallback: number): Result<string, number> => {
  const port = Number(text ?? fallback)
  return Number.isInteger(port) && port >= 0 && port <= 65_535 ? ok(port) : err(`${name} must be a port number, got "${text}"`)
}

/** `sku-a=100,sku-b=5`: every entry a valid SKU and a non-negative whole number of units. */
const parseSeedStock = (text: string): Result<string, readonly StockSeed[]> =>
  text
    .split(",")
    .filter((entry) => entry.trim() !== "")
    .reduce<Result<string, readonly StockSeed[]>>((parsed, entry) => {
      if (!parsed.ok) return parsed
      const [skuText = "", quantityText = ""] = entry.split("=").map((part) => part.trim())
      const sku = Sku(skuText)
      const quantity = Quantity(quantityText === "" ? Number.NaN : Number(quantityText))
      return sku.ok && quantity.ok ? ok([...parsed.value, { sku: sku.value, quantity: quantity.value }]) : err(`PFB_SEED_STOCK: "${entry}" is not <sku>=<units>`)
    }, ok([]))

/** `true` or `false`; unset or empty is `false`. */
const parseFlag = (name: string, text: string | undefined): Result<string, boolean> =>
  text === undefined || text === "" || text === "false" ? ok(false) : text === "true" ? ok(true) : err(`${name} must be "true" or "false", got "${text}"`)

const nonEmpty = (value: string | undefined): string | undefined => (value === undefined || value === "" ? undefined : value)

/** Reads the command line (`--role=web|worker|relay|scheduler|consumer|mcp|all`, default `all`) and the environment. */
export const parseConfig = (
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): Result<string, AppConfig> => {
  const role = parseRole(argv)
  if (!role.ok) return role
  const port = parsePort("PORT", env["PORT"], 3000)
  if (!port.ok) return port
  const mcpPort = parsePort("MCP_PORT", nonEmpty(env["MCP_PORT"]), defaultMcpPort)
  if (!mcpPort.ok) return mcpPort
  const seedStock = parseSeedStock(env["PFB_SEED_STOCK"] ?? defaultSeedStock)
  if (!seedStock.ok) return seedStock

  const kafkaBrokers = parseBrokers(env["KAFKA_BROKERS"] ?? "")
  if (role.value === "consumer" && kafkaBrokers.length === 0) return err("--role=consumer needs KAFKA_BROKERS: the consumer reads from Kafka")

  const rabbitUrl = nonEmpty(env["RABBITMQ_URL"])
  const databaseUrl = nonEmpty(env["DATABASE_URL"])
  const workflowDatabaseUrl = nonEmpty(env["WORKFLOW_DATABASE_URL"])
  const mcpWriteToken = nonEmpty(env["MCP_WRITE_TOKEN"])
  const revealPayloads = parseFlag("DASHBOARD_REVEAL_PAYLOADS", env["DASHBOARD_REVEAL_PAYLOADS"])
  if (!revealPayloads.ok) return revealPayloads
  if (databaseUrl === undefined && role.value !== "all") {
    return err(`--role=${role.value} needs DATABASE_URL: without a database everything runs in memory in one process (--role=all)`)
  }
  if (databaseUrl === undefined && workflowDatabaseUrl !== undefined) return err("WORKFLOW_DATABASE_URL needs DATABASE_URL")

  return ok({
    role: role.value,
    port: port.value,
    mcpPort: mcpPort.value,
    mcpHost: nonEmpty(env["MCP_HOST"]) ?? defaultMcpHost,
    seedStock: seedStock.value,
    ...(revealPayloads.value ? { revealDashboardPayloads: true as const } : {}),
    ...(kafkaBrokers.length === 0 ? {} : { kafkaBrokers }),
    ...(mcpWriteToken === undefined ? {} : { mcpWriteToken }),
    ...(rabbitUrl === undefined ? {} : { rabbitUrl }),
    ...(databaseUrl === undefined ? {} : { databaseUrl }),
    ...(workflowDatabaseUrl === undefined ? {} : { workflowDatabaseUrl }),
  })
}
