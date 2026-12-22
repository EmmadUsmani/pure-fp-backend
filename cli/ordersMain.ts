import { openHandlers } from "../app/roles/index.ts"
import type { OrdersExitCode } from "./orders/context.ts"
import { runOrders } from "./orders/run.ts"

type Environment = Readonly<Record<string, string | undefined>>

export const main = async (argv: readonly string[], environment: Environment): Promise<OrdersExitCode> => {
  const { handlers, close } = openHandlers(environment)
  try {
    return await runOrders(argv, { handlers, out: (line) => console.log(line) })
  } catch (error) {
    console.error(`error: ${error instanceof Error ? error.message : String(error)}`)
    return 1
  } finally {
    await close()
  }
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2), process.env)
