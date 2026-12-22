import { pgWorkflowStore } from "@pure-fp-backend/framework/adapters/pg"
import { createDatabase, defaultDatabaseUrl } from "@pure-fp-backend/framework/db"
import { aesGcmCodec, identityCodec, type PayloadCodec } from "@pure-fp-backend/framework/runtime"
import type { ExitCode } from "./context.ts"
import { run } from "./run.ts"
import { workflows } from "./registry.ts"

type Environment = Readonly<Record<string, string | undefined>>

const codecFrom = (environment: Environment): PayloadCodec => {
  const key = environment.PFB_PAYLOAD_KEY
  return key === undefined || key === "" ? identityCodec : aesGcmCodec(Buffer.from(key, "hex"))
}

export const main = async (argv: readonly string[], environment: Environment): Promise<ExitCode> => {
  const url = environment.WORKFLOW_DATABASE_URL ?? environment.DATABASE_URL ?? defaultDatabaseUrl
  const database = createDatabase({ url })
  try {
    const store = pgWorkflowStore(database, { codec: codecFrom(environment) })
    return await run(argv, { store, workflows, out: (line) => console.log(line) })
  } catch (error) {
    console.error(`error: ${error instanceof Error ? error.message : String(error)}`)
    return 1
  } finally {
    await database.close()
  }
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2), process.env)
