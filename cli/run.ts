import { parseCommand, usage } from "./args.ts"
import { inspect } from "./commands/inspect.ts"
import { replayCommand } from "./commands/replay.ts"
import type { CliContext, ExitCode } from "./context.ts"

/** Runs one command line against `context`; resolves to the process exit code. */
export const run = async (argv: readonly string[], context: CliContext): Promise<ExitCode> => {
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
