import type { Emitter } from "./context.ts"

export const emitRequests: Emitter = ({ header, names, table, domainModule }) => {
  const { pascal, camel } = names
  const key = table.key.property
  return `${header}

import { defineRequest } from "@pure-fp-backend/framework"
import type { ${pascal}, ${pascal}Event } from "${domainModule}"

/** A save was refused because the stored version is no longer the one the caller loaded. */
export type VersionConflict = {
  readonly tag: "VersionConflict"
  readonly expected: number
  readonly actual: number
}

/** Loads the current ${camel}; \`version\` is 0 when it does not exist yet. */
export const Load${pascal} = defineRequest<
  { readonly ${key}: ${pascal}["${key}"] },
  never,
  { readonly ${camel}: ${pascal} | undefined; readonly version: number }
>()("${table.tableName}/Load")

/** Stores the new state if the stored version is still \`expectedVersion\`; the events go to the outbox in the same transaction. */
export const Save${pascal} = defineRequest<
  { readonly ${camel}: ${pascal}; readonly expectedVersion: number; readonly events: readonly ${pascal}Event[] },
  VersionConflict,
  { readonly version: number }
>()("${table.tableName}/Save")
`
}
