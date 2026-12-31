import type { Result } from "@pure-fp-backend/framework"
import { runEphemeral, type RunResult } from "@pure-fp-backend/framework/runtime"
import { cancelOrder, placeOrder } from "../../../modules/checkout/index.pure.ts"
import { getOrder } from "../../../modules/orders/index.pure.ts"
import { parseOrdersCommand, usage, type OrdersCommand } from "./args.ts"
import type { OrdersContext, OrdersExitCode } from "./context.ts"

type Answer = RunResult<Result<{ readonly tag: string }, unknown>>

/** Without a key every invocation is its own operation, as an HTTP call without an `Idempotency-Key` is. */
const workflowIdOf = (command: OrdersCommand): string | undefined =>
  "idempotencyKey" in command ? `cli:${command.name}:key:${command.idempotencyKey}` : undefined

const execute = (command: OrdersCommand, context: OrdersContext): Promise<Answer> => {
  const workflowId = workflowIdOf(command)
  const options = { handlers: context.handlers, ...(workflowId === undefined ? {} : { workflowId }) }
  switch (command.name) {
    case "get":
      return runEphemeral(getOrder, command.input, options)
    case "cancel":
      return runEphemeral(cancelOrder, command.input, options)
    case "place":
      return runEphemeral(placeOrder, command.input, options)
  }
}

const print = (context: OrdersContext, value: unknown): void => context.out(JSON.stringify(value, null, 2))

/** Runs one command line, the same workflows the HTTP routes and MCP tools run; resolves to the process exit code. */
export const runOrders = async (argv: readonly string[], context: OrdersContext): Promise<OrdersExitCode> => {
  const command = parseOrdersCommand(argv)
  if (!command.ok) {
    context.out(`error: ${command.error}\n\n${usage}`)
    return 2
  }
  const run = await execute(command.value, context)
  if (!run.ok) {
    print(context, { error: run.error.tag, message: run.error.message })
    return 1
  }
  if (!run.output.ok) {
    print(context, { error: run.output.error.tag })
    return 1
  }
  print(context, run.output.value)
  return 0
}
