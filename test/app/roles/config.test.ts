import { describe, expect, it } from "vitest"
import { parseConfig } from "../../../app/roles/index.ts"

const database = { DATABASE_URL: "postgres://pfb:pfb@127.0.0.1:55432/pfb" }

describe("parseConfig", () => {
  it("defaults to every role, port 3000 and the demo stock, in memory", () => {
    const config = parseConfig([], {})
    expect(config).toMatchObject({ ok: true, value: { role: "all", port: 3000 } })
    expect(config.ok && config.value.databaseUrl).toBeUndefined()
    expect(config.ok && config.value.seedStock).toEqual([
      { sku: "sku-a", quantity: 100 },
      { sku: "sku-b", quantity: 100 },
    ])
  })

  it.each(["web", "worker", "relay", "scheduler", "mcp", "all"])("accepts --role=%s with a database", (role) => {
    expect(parseConfig([`--role=${role}`], database)).toMatchObject({ ok: true, value: { role } })
  })

  it("reads the port and both database urls from the environment", () => {
    expect(parseConfig([], { ...database, PORT: "8080", WORKFLOW_DATABASE_URL: "postgres://other/wf" })).toMatchObject({
      ok: true,
      value: { port: 8080, databaseUrl: database.DATABASE_URL, workflowDatabaseUrl: "postgres://other/wf" },
    })
  })

  it("serves MCP on 127.0.0.1:3001 without a write token, unless the environment says otherwise", () => {
    const config = parseConfig(["--role=mcp"], database)
    expect(config).toMatchObject({ ok: true, value: { mcpPort: 3001, mcpHost: "127.0.0.1" } })
    expect(config.ok && config.value.mcpWriteToken).toBeUndefined()
    expect(parseConfig(["--role=mcp"], { ...database, MCP_PORT: "8787", MCP_HOST: "0.0.0.0", MCP_WRITE_TOKEN: "s3cret" })).toMatchObject({
      ok: true,
      value: { mcpPort: 8787, mcpHost: "0.0.0.0", mcpWriteToken: "s3cret" },
    })
  })

  it("keeps the dashboard's payloads hidden unless DASHBOARD_REVEAL_PAYLOADS is true", () => {
    const hidden = parseConfig([], {})
    expect(hidden.ok && hidden.value.revealDashboardPayloads).toBeUndefined()
    expect(parseConfig([], { DASHBOARD_REVEAL_PAYLOADS: "" })).toMatchObject({ ok: true })
    expect(parseConfig([], { DASHBOARD_REVEAL_PAYLOADS: "false" })).toMatchObject({ ok: true })
    expect(parseConfig([], { DASHBOARD_REVEAL_PAYLOADS: "true" })).toMatchObject({ ok: true, value: { revealDashboardPayloads: true } })
    expect(parseConfig([], { DASHBOARD_REVEAL_PAYLOADS: "yes" })).toEqual({
      ok: false,
      error: 'DASHBOARD_REVEAL_PAYLOADS must be "true" or "false", got "yes"',
    })
  })

  it("treats an empty DATABASE_URL as not set", () => {
    expect(parseConfig([], { DATABASE_URL: "" })).toMatchObject({ ok: true, value: { role: "all" } })
  })

  it("reads PFB_SEED_STOCK, where an empty value seeds nothing", () => {
    expect(parseConfig([], { PFB_SEED_STOCK: "sku-x=5, sku-y=0" })).toMatchObject({
      ok: true,
      value: { seedStock: [{ sku: "sku-x", quantity: 5 }, { sku: "sku-y", quantity: 0 }] },
    })
    expect(parseConfig([], { PFB_SEED_STOCK: "" })).toMatchObject({ ok: true, value: { seedStock: [] } })
  })

  it.each([
    [["--role=cook"], database, 'unknown role "cook"'],
    [["--role=web", "--verbose"], database, 'unexpected argument "--verbose"'],
    [["web"], database, 'unexpected argument "web"'],
    [[], { ...database, PORT: "http" }, "PORT must be a port number"],
    [[], { PORT: "70000" }, "PORT must be a port number"],
    [[], { MCP_PORT: "mcp" }, "MCP_PORT must be a port number"],
    [[], { PFB_SEED_STOCK: "sku-a" }, "PFB_SEED_STOCK"],
    [[], { PFB_SEED_STOCK: "sku-a=-1" }, "PFB_SEED_STOCK"],
    [[], { WORKFLOW_DATABASE_URL: "postgres://other/wf" }, "WORKFLOW_DATABASE_URL needs DATABASE_URL"],
  ])("rejects %j with a clear message", (argv, env, message) => {
    const config = parseConfig(argv, env)
    expect(config.ok).toBe(false)
    expect(!config.ok && config.error).toContain(message)
  })

  it.each(["web", "worker", "relay", "scheduler", "mcp"])("refuses --role=%s without a database, naming the way out", (role) => {
    const config = parseConfig([`--role=${role}`], {})
    expect(!config.ok && config.error).toBe(
      `--role=${role} needs DATABASE_URL: without a database everything runs in memory in one process (--role=all)`,
    )
  })
})
