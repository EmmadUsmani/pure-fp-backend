import { parseArgs } from "node:util"
import { err, ok, type Result } from "../core/index.pure.ts"
import type { ReplayMode } from "./commands/replay.ts"

export type Command =
  | { readonly name: "inspect"; readonly id: string; readonly json: boolean }
  | { readonly name: "replay"; readonly id: string; readonly mode: ReplayMode; readonly json: boolean }

export const usage = [
  "usage: node src/app/cli/main.ts <command> [options]",
  "",
  "  workflow:inspect <id> [--json]",
  "      the instance, its recorded history and what replaying it says comes next",
  "  workflow:replay <id> --until <k> [--json]",
  "      replay only the first k history entries: where the workflow stood after step k - 1",
  "  workflow:replay <id> --what-if <k>=<json> [--json]",
  "      answer step k with <json> instead of its recorded result, drop the entries after it, and replay",
  "",
  "k counts the # column of workflow:inspect from 0. Environment: DATABASE_URL, WORKFLOW_DATABASE_URL, PFB_PAYLOAD_KEY (hex).",
].join("\n")

const nonNegativeInteger = (text: string): number | undefined => (/^\d+$/.test(text) ? Number(text) : undefined)

const parseWhatIf = (text: string): Result<string, ReplayMode> => {
  const separator = text.indexOf("=")
  const step = nonNegativeInteger(text.slice(0, separator))
  if (separator < 0 || step === undefined) return err(`--what-if expects <k>=<json>, got "${text}"`)
  try {
    return ok({ kind: "whatIf", step, result: JSON.parse(text.slice(separator + 1)) as unknown })
  } catch {
    return err(`--what-if ${step}=... is not valid JSON`)
  }
}

const parseMode = (until: string | undefined, whatIf: string | undefined): Result<string, ReplayMode> => {
  if ((until === undefined) === (whatIf === undefined)) return err("workflow:replay needs exactly one of --until <k> or --what-if <k>=<json>")
  if (whatIf !== undefined) return parseWhatIf(whatIf)
  const step = nonNegativeInteger(until ?? "")
  return step === undefined ? err(`--until expects a non-negative integer, got "${until}"`) : ok({ kind: "until", step })
}

/** The command line after `node src/app/cli/main.ts`, as a command or the usage error to print. */
export const parseCommand = (argv: readonly string[]): Result<string, Command> => {
  try {
    const { positionals, values } = parseArgs({
      args: [...argv],
      allowPositionals: true,
      options: {
        json: { type: "boolean", default: false },
        until: { type: "string" },
        "what-if": { type: "string" },
      },
    })
    const [name, id, ...extra] = positionals
    if (id === undefined || extra.length > 0) return err("expected a command and exactly one workflow id")
    const json = values.json
    if (name === "workflow:inspect") {
      return values.until !== undefined || values["what-if"] !== undefined
        ? err("workflow:inspect takes no --until or --what-if")
        : ok({ name: "inspect", id, json })
    }
    if (name === "workflow:replay") {
      const mode = parseMode(values.until, values["what-if"])
      return mode.ok ? ok({ name: "replay", id, mode: mode.value, json }) : mode
    }
    return err(`unknown command "${name}"`)
  } catch (error) {
    return err(error instanceof Error ? error.message : String(error))
  }
}
