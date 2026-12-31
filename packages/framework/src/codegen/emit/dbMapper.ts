import type { ColumnModel } from "../columns.ts"
import { checkerOf, commonHelpers, renderHelpers, type HelperRegistry } from "./checks.ts"
import type { Emitter } from "./context.ts"

const helpers: HelperRegistry = {
  ...commonHelpers,
  asTimestamp: {
    source: `const asTimestamp: Checker<string> = (value, field) =>
  value instanceof Date && !Number.isNaN(value.getTime()) ? ok(value.toISOString()) : err(\`\${field}: expected a valid date, got \${typeof value}\`)`,
    needs: ["Checker"],
  },
}

const optionally = (column: ColumnModel, access: string, convert: string): string =>
  column.nullable ? `${access} === null ? null : ${convert}` : convert

/** The row value for a domain value. Timestamps travel as ISO strings in the domain and are `Date`s in the row. */
const toRowValue = (column: ColumnModel, entity: string): string => {
  const access = `${entity}.${column.property}`
  const { tag } = column.kind
  if (tag === "timestamp") return optionally(column, access, `new Date(${access})`)
  if (tag === "list") return optionally(column, access, `[...${access}]`)
  if (tag === "json" || tag === "opaque") return `${access}, // TODO: convert the domain value to what the column stores`
  return access
}

export const emitDbMapper: Emitter = ({ header, names, table, tableExport, tableModule, domainModule }) => {
  const { pascal, camel } = names
  const checked = table.columns.map((column) => ({ column, checker: checkerOf(column) }))
  const used = checked.flatMap(({ checker }) => checker?.helpers ?? [])

  const toRowLines = [
    ...table.columns.map((column) => {
      const value = toRowValue(column, camel)
      return value.includes("// TODO") ? `  ${column.property}: ${value}` : `  ${column.property}: ${value},`
    }),
    "  version,",
  ]

  const checkLines = checked.flatMap(({ column: { property }, checker }) =>
    checker === undefined
      ? [`  const ${property} = row.${property} // TODO: validate the shape of ${property} and narrow it to the domain type`]
      : [`  const ${property} = ${checker.expression}(row.${property}, "${property}")`, `  if (!${property}.ok) return corrupt(row, ${property}.error)`],
  )
  const fromRowFields = checked.map(({ column: { property }, checker }) => (checker === undefined ? `    ${property},` : `    ${property}: ${property}.value,`))

  return `${header}

import { err, ok, type Result } from "@pure-fp-backend/framework"
import type { ${tableExport} } from "${tableModule}"
import type { ${pascal} } from "${domainModule}"

/** A fully populated row: also usable wherever an insert is expected. */
export type ${pascal}Row = typeof ${tableExport}.$inferSelect

/** A stored row that does not describe a valid ${camel}: an infrastructure fault, not a domain outcome. */
export type CorruptRow = {
  readonly tag: "CorruptRow"
  readonly table: "${table.tableName}"
  readonly key: string
  readonly reason: string
}

export const describeCorruptRow = ({ table, key, reason }: CorruptRow): string => \`corrupt row \${table}/\${key}: \${reason}\`

/** For \`Load\`: a corrupt row makes the adapter reject (the runtime retries, then reports \`Unavailable\`) instead of answering. */
export const valueOrThrow = <A>(result: Result<CorruptRow, A>): A => {
  if (!result.ok) throw new Error(describeCorruptRow(result.error))
  return result.value
}

${renderHelpers(helpers, used)}

const corrupt = (row: ${pascal}Row, reason: string) =>
  err<CorruptRow>({ tag: "CorruptRow", table: "${table.tableName}", key: String(row.${table.key.property}), reason })

export const ${camel}ToRow = (${camel}: ${pascal}, version: number): ${pascal}Row => ({
${toRowLines.join("\n")}
})

/** Validates every column before it becomes a ${pascal}; a row that is not a valid ${camel} is a \`CorruptRow\`. */
export const ${camel}FromRow = (row: ${pascal}Row): Result<CorruptRow, ${pascal}> => {
${checkLines.join("\n")}
  return ok({
${fromRowFields.join("\n")}
  })
}
`
}
