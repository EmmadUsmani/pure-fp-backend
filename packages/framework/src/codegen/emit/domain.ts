import { domainType } from "../columns.ts"
import type { Emitter } from "./context.ts"

/** A starting point for the domain type when none exists yet: the row without its version, and an event type to narrow. */
export const emitDomain: Emitter = ({ header, names, table }) => `${header}

/** The ${names.pascal} as the workflows see it: one field per column of \`${table.tableName}\`, except \`version\`. */
export type ${names.pascal} = {
${table.columns.map((column) => `  readonly ${column.property}: ${domainType(column)}`).join("\n")}
}

// TODO: replace with a union of the events ${names.pascal} workflows emit; each is stored in the outbox when a save succeeds.
export type ${names.pascal}Event = { readonly type: string }
`
