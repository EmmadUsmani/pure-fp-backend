import { domainType, type ColumnModel } from "../columns.ts"
import { checkerOf, commonHelpers, renderHelpers, type HelperRegistry } from "./checks.ts"
import type { Emitter } from "./context.ts"

const helpers: HelperRegistry = {
  ...commonHelpers,
  asTimestamp: {
    source: `/** An ISO 8601 timestamp, kept as the string the client sent. */
const asTimestamp: Checker<string> = (value, field) =>
  typeof value === "string" && !Number.isNaN(Date.parse(value)) ? ok(value) : err(\`\${field}: expected an ISO 8601 timestamp\`)`,
    needs: ["Checker"],
  },
  Field: {
    source: `type Field<A> = { readonly ok: true; readonly value: A } | { readonly ok: false; readonly issue: StandardSchemaV1Issue }`,
  },
  fieldOf: {
    source: `const fieldOf = <A>(check: Check<A>, path: string): Field<A> =>
  check.ok ? check : { ok: false, issue: { message: check.error, path: [path] } }`,
    needs: ["Field", "Check"],
  },
  isRecord: {
    source: `const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)`,
  },
  required: {
    source: `const required = <A>(record: Record<string, unknown>, key: string, check: Checker<A>): Field<A> =>
  fieldOf(record[key] === undefined ? err(\`\${key}: is required\`) : check(record[key], key), key)`,
    needs: ["fieldOf", "Checker"],
  },
  optional: {
    source: `const optional = <A>(record: Record<string, unknown>, key: string, check: Checker<A>): Field<A | undefined> =>
  record[key] === undefined ? { ok: true, value: undefined } : fieldOf(check(record[key], key), key)`,
    needs: ["fieldOf", "Checker"],
  },
  anything: {
    source: `const anything: Checker<unknown> = (value) => ok(value)`,
    needs: ["Checker"],
  },
}

const isOptional = ({ nullable, defaulted }: ColumnModel): boolean => nullable || defaulted

export const emitInputSchema: Emitter = ({ header, names, table }) => {
  const { pascal } = names
  const inputs = table.columns
    .filter(({ generated }) => !generated)
    .map((column) => ({ column, checker: checkerOf(column) }))
  const used = [
    "isRecord",
    ...inputs.flatMap(({ column, checker }) => [
      isOptional(column) ? "optional" : "required",
      ...(checker?.helpers ?? ["anything"]),
    ]),
  ]

  const typeLines = inputs.map(({ column }) => `  readonly ${column.property}${isOptional(column) ? "?" : ""}: ${domainType(column)}`)
  const fieldLines = inputs.map(({ column, checker }) => {
    const call = isOptional(column) ? "optional" : "required"
    return checker === undefined
      ? `      const ${column.property} = ${call}(record, "${column.property}", anything) // TODO: validate the shape of this value`
      : `      const ${column.property} = ${call}(record, "${column.property}", ${checker.expression})`
  })
  const properties = inputs.map(({ column }) => column.property)
  const valueFields = inputs.map(({ column }) =>
    isOptional(column)
      ? `...(${column.property}.value === undefined ? {} : { ${column.property}: ${column.property}.value })`
      : `${column.property}: ${column.property}.value`,
  )

  const body =
    inputs.length === 0
      ? "      return { value: {} }"
      : [
          `      const record = value`,
          ...fieldLines,
          `      const issues = [\n${properties.map((property) => `        ${property},`).join("\n")}\n      ].flatMap((field) => (field.ok ? [] : [field.issue]))`,
          `      if (\n${properties.map((property) => `        !${property}.ok`).join(" ||\n")}\n      ) {\n        return { issues }\n      }`,
          `      return {\n        value: {\n${valueFields.map((field) => `          ${field},`).join("\n")}\n        },\n      }`,
        ].join("\n")

  return `${header}

import { err, ok, type Result } from "@pure-fp-backend/framework"
import type { StandardSchemaV1, StandardSchemaV1Issue } from "@pure-fp-backend/framework/http"

/** The fields a client supplies to create a ${names.camel}: every column the database does not fill in itself. */
export type Create${pascal}Input = {
${typeLines.join("\n")}
}

${renderHelpers(helpers, used)}

/**
 * A Standard Schema for the create input, written without a validation library so the generated code adds no
 * dependency. Swap it for a Zod, Valibot or Effect schema whenever you need more than these checks.
 */
export const Create${pascal}InputSchema: StandardSchemaV1<unknown, Create${pascal}Input> = {
  "~standard": {
    version: 1,
    vendor: "pfb-codegen",
    validate: (value) => {
      if (!isRecord(value)) return { issues: [{ message: "expected an object" }] }
${body}
    },
  },
}
`
}
