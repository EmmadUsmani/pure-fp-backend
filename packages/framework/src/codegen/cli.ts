#!/usr/bin/env node
import path from "node:path"
import { pathToFileURL } from "node:url"
import { parseArgs } from "node:util"
import { isTable } from "drizzle-orm"
import type { PgTable } from "drizzle-orm/pg-core"
import { generateEntity } from "./generateEntity.ts"
import { entityNames } from "./names.ts"

export const usage = `usage: pfb-generate entity --table <module>#<export> --entity <Name> --out <dir> [--domain <module>] [--force]

  --table    the module that exports the Drizzle table, and the export's name (./app/schema/customers.ts#customers)
  --entity   the PascalCase entity name (Customer)
  --out      the folder to write <entity>/ into
  --domain   the .pure.ts module exporting <Entity> and <Entity>Event; omitted, a starter types.pure.ts is generated
  --force    overwrite generated files that differ from what would be written`

const isPath = (specifier: string): boolean => specifier.startsWith(".") || path.isAbsolute(specifier)

/** The specifier to write in a generated file: a path given on the command line becomes one relative to the entity folder. */
const specifierFrom = (entityDirectory: string, specifier: string): string => {
  if (!isPath(specifier)) return specifier
  const relative = path.relative(entityDirectory, path.resolve(specifier))
  return relative.startsWith(".") ? relative : `./${relative}`
}

/** `requests.pure.ts` imports the domain module, and a pure file may import only pure files. A package name can't be checked here. */
const assertPureDomain = (specifier: string): void => {
  if (!isPath(specifier) || specifier.endsWith(".pure.ts")) return
  throw new Error(`--domain must be a .pure.ts module, because the generated requests.pure.ts imports it; got ${specifier}`)
}

const loadTable = async (specifier: string, exportName: string): Promise<PgTable> => {
  const loaded = (await import(isPath(specifier) ? pathToFileURL(path.resolve(specifier)).href : specifier)) as Record<string, unknown>
  const table = loaded[exportName]
  if (!isTable(table)) throw new Error(`${specifier} does not export a Drizzle table named "${exportName}"`)
  return table as PgTable
}

/** Runs one command line; resolves to the process exit code. */
export const main = async (argv: readonly string[], out: (line: string) => void = console.log): Promise<0 | 1 | 2> => {
  const [command, ...rest] = argv
  if (command !== "entity") {
    out(usage)
    return 2
  }
  try {
    const { values } = parseArgs({
      args: [...rest],
      options: {
        table: { type: "string" },
        entity: { type: "string" },
        out: { type: "string" },
        domain: { type: "string" },
        force: { type: "boolean", default: false },
      },
    })
    const [tableModule, tableExportName] = (values.table ?? "").split("#")
    if (!tableModule || !tableExportName || values.entity === undefined || values.out === undefined) {
      out(usage)
      return 2
    }
    if (values.domain !== undefined) assertPureDomain(values.domain)
    const entityDirectory = path.resolve(values.out, entityNames(values.entity).camel)
    const written = generateEntity({
      table: await loadTable(tableModule, tableExportName),
      tableExportName,
      tableModule: specifierFrom(entityDirectory, tableModule),
      entity: values.entity,
      ...(values.domain === undefined ? {} : { domainModule: specifierFrom(entityDirectory, values.domain) }),
      outDir: values.out,
      regenerateCommand: `pfb-generate entity --table ${values.table} --entity ${values.entity} --out ${values.out}${values.domain === undefined ? "" : ` --domain ${values.domain}`}`,
      force: values.force,
    })
    written.forEach((file) => out(`generated ${path.relative(process.cwd(), file)}`))
    return 0
  } catch (error) {
    out(`error: ${error instanceof Error ? error.message : String(error)}`)
    return 1
  }
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2))
