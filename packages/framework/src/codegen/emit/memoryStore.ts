import type { Emitter } from "./context.ts"

export const emitMemoryStore: Emitter = ({ header, names, table, domainModule }) => {
  const { pascal, camel } = names
  const key = table.key.property
  return `${header}

import { err, ok } from "@pure-fp-backend/framework"
import { combineHandlers, handler, type Handlers } from "@pure-fp-backend/framework/runtime"
import type { ${pascal}, ${pascal}Event } from "${domainModule}"
import { Load${pascal}, Save${pascal} } from "./requests.ts"

type Stored = { readonly ${camel}: ${pascal}; readonly version: number }

export type Memory${pascal}Store = {
  readonly handlers: Handlers
  snapshot(): ReadonlyMap<${pascal}["${key}"], Stored>
  savedEvents(): readonly ${pascal}Event[]
}

/** ${pascal}s in memory, with the same behaviour as \`pg${pascal}Store\`: a save only succeeds from the version the caller loaded. */
export const memory${pascal}Store = (): Memory${pascal}Store => {
  const entries = new Map<${pascal}["${key}"], Stored>()
  const log: ${pascal}Event[] = []

  return {
    handlers: combineHandlers(
      handler(Load${pascal}, async ({ ${key} }) => {
        const stored = entries.get(${key})
        return ok({ ${camel}: stored?.${camel}, version: stored?.version ?? 0 })
      }),
      handler(Save${pascal}, async ({ ${camel}, expectedVersion, events }) => {
        const actual = entries.get(${camel}.${key})?.version ?? 0
        if (actual !== expectedVersion) return err({ tag: "VersionConflict", expected: expectedVersion, actual })
        const version = actual + 1
        entries.set(${camel}.${key}, { ${camel}, version })
        log.push(...events)
        return ok({ version })
      }),
    ),
    snapshot: () => new Map(entries),
    savedEvents: () => [...log],
  }
}
`
}
