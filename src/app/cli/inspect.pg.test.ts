import { execFile, spawnSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import { promisify } from "node:util"
import { describe, expect, it } from "vitest"
import { memoryWorkflowStore } from "@pure-fp-backend/framework/workflow-store/memory"
import { dbWorkflowStore } from "@pure-fp-backend/framework/workflow-store/db"
import { defaultDatabaseUrl } from "@pure-fp-backend/framework/db"
import { aesGcmCodec } from "@pure-fp-backend/framework/runtime"
import { inspect } from "@pure-fp-backend/framework/cli"
import { workflows } from "./registry.ts"
import { checkout } from "../../modules/checkout/index.pure.ts"
import { checkoutId, checkoutRun, parsed, seedCompleted } from "./cli.fixtures.ts"
import { o1 } from "../../modules/orders/orders.fixtures.ts"
import { useWorkflowDatabase } from "@pure-fp-backend/framework/testing/db"

const run = promisify(execFile)
const database = useWorkflowDatabase()
const databaseUrl = process.env.DATABASE_URL ?? defaultDatabaseUrl

const printed = async (store: Parameters<typeof inspect>[0]["store"], options: { readonly json: boolean }) => {
  const lines: string[] = []
  const code = await inspect({ store, workflows, out: (line) => void lines.push(line) }, checkoutId, options)
  return { code, text: lines.join("\n") }
}

// Node strips types without transforming them, so `node src/app/cli/main.ts` needs every module it loads to be erasable TypeScript.
const entryLoads = spawnSync(process.execPath, ["--input-type=module", "-e", "await import(\"@pure-fp-backend/framework/workflow-store/db\")"]).status === 0

const cli = (args: readonly string[], env: Record<string, string>) =>
  run(process.execPath, ["src/app/cli/main.ts", ...args], { env: { PATH: process.env.PATH ?? "", DATABASE_URL: databaseUrl, ...env } }).then(
    ({ stdout }) => ({ code: 0, stdout }),
    (failure: { readonly code: number; readonly stdout: string; readonly stderr: string }) => ({
      code: failure.code,
      stdout: failure.stdout + failure.stderr,
    }),
  )

describe("workflow:inspect over the Postgres store", () => {
  it("prints what it prints over the in-memory store", async () => {
    const memory = memoryWorkflowStore()
    const pg = dbWorkflowStore(database)
    await seedCompleted(memory, checkout, checkoutId, { orderId: o1 }, checkoutRun())
    await seedCompleted(pg, checkout, checkoutId, { orderId: o1 }, checkoutRun())

    const fromPg = await printed(pg, { json: false })
    expect(fromPg.code).toBe(0)
    expect(fromPg.text).toContain("history (12 entries)")
    expect(fromPg.text).toContain("replay: done")
    expect(fromPg.text.split("\n")).toHaveLength((await printed(memory, { json: false })).text.split("\n").length)
    expect(parsed((await printed(pg, { json: true })).text)).toEqual(parsed((await printed(memory, { json: true })).text))
  })

  it("an unknown id exits 1", async () => {
    const { code, text } = await printed(dbWorkflowStore(database), { json: false })
    expect(code).toBe(1)
    expect(text).toBe(`error: no workflow instance with id "${checkoutId}"`)
  })

  it.skipIf(!entryLoads)("the node src/app/cli/main.ts entry reads WORKFLOW_DATABASE_URL, and decrypts with PFB_PAYLOAD_KEY", async () => {
    const key = randomBytes(32)
    await seedCompleted(dbWorkflowStore(database, { codec: aesGcmCodec(key) }), checkout, checkoutId, { orderId: o1 }, checkoutRun())
    const env = { WORKFLOW_DATABASE_URL: databaseUrl, DATABASE_URL: "postgres://nobody@127.0.0.1:1/none" }

    const withKey = await cli(["workflow:inspect", checkoutId], { ...env, PFB_PAYLOAD_KEY: key.toString("hex") })
    expect(withKey.code).toBe(0)
    expect(withKey.stdout).toContain("workflow  checkout (checkout-o-1)")
    expect(withKey.stdout).toContain("payments/Capture")
    expect(withKey.stdout).toContain("replay: done")

    const withoutKey = await cli(["workflow:inspect", checkoutId], env)
    expect(withoutKey.code).toBe(1)
    expect(withoutKey.stdout).toContain("error:")

    const missing = await cli(["workflow:replay", "nope", "--until", "1"], env)
    expect(missing.code).toBe(1)
    expect(missing.stdout).toContain(`error: no workflow instance with id "nope"`)

    const usage = await cli(["workflow:replay", checkoutId], env)
    expect(usage.code).toBe(2)
    expect(usage.stdout).toContain("usage: node src/app/cli/main.ts")
  })
})
