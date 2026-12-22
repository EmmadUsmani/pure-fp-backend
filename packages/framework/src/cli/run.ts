import { parseCommand, usage } from "./args.ts"
import { inspect } from "./commands/inspect.ts"
import { replayCommand } from "./commands/replay.ts"
import type { CliContext, ExitCode } from "./context.ts"

export type CliOptions = CliContext & { readonly argv: readonly string[] }

/** Runs one command line (`workflow:inspect`, `workflow:replay`) against the store and workflows; resolves to the process exit code. */
export const runCli = async ({ argv, ...context }: CliOptions): Promise<ExitCode> => {
  const command = parseCommand(argv)
  if (!command.ok) {
    context.out(`error: ${command.error}\n\n${usage}`)
    return 2
  }
  const { value } = command
  return value.name === "inspect"
    ? inspect(context, value.id, value)
    : replayCommand(context, value.id, value.mode, value)
}
