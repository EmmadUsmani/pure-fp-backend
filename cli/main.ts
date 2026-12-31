import { dbWorkflowStore } from "@pure-fp-backend/framework/workflow-store/db"
import { createDatabase, defaultDatabaseUrl } from "@pure-fp-backend/framework/db"
import { aesGcmCodec, identityCodec, type PayloadCodec } from "@pure-fp-backend/framework/runtime"
import { runCli, type ExitCode } from "@pure-fp-backend/framework/cli"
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
    const store = dbWorkflowStore(database, { codec: codecFrom(environment) })
    return await runCli({ argv, store, workflows, out: (line) => console.log(line) })
  } catch (error) {
    console.error(`error: ${error instanceof Error ? error.message : String(error)}`)
    return 1
  } finally {
    await database.close()
  }
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2), process.env)
