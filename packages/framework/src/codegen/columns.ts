import { getTableColumns, getTableName, type Column } from "drizzle-orm"
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core"

/** What the generator knows how to map from a column to the domain. `opaque` is a column it can't: the mapper marks it with a TODO. */
export type ColumnKind =
  | { readonly tag: "text" }
  | { readonly tag: "enum"; readonly values: readonly string[] }
  | { readonly tag: "integer" }
  | { readonly tag: "number" }
  | { readonly tag: "boolean" }
  | { readonly tag: "timestamp" }
  | { readonly tag: "json" }
  | { readonly tag: "list"; readonly item: ColumnKind }
  | { readonly tag: "opaque" }

export type ColumnModel = {
  /** The key in the table definition, which is also the key in the row type. */
  readonly property: string
  readonly kind: ColumnKind
  readonly nullable: boolean
  /** The database fills the column in when an insert omits it: optional in the create input. */
  readonly defaulted: boolean
  /** The database owns the value (serial, generated, a primary key with a default): not part of the create input. */
  readonly generated: boolean
}

export type TableModel = {
  /** The SQL name of the table: also the prefix of the request types. */
  readonly tableName: string
  /** The primary key column. */
  readonly key: ColumnModel
  /** Every column except `version`, the key included, in declaration order. */
  readonly columns: readonly ColumnModel[]
}

const identifier = /^[A-Za-z_$][A-Za-z0-9_$]*$/
const integerTypes = new Set(["PgInteger", "PgSmallInt", "PgSerial", "PgSmallSerial", "PgBigInt53", "PgBigSerial53"])
const serialTypes = new Set(["PgSerial", "PgSmallSerial", "PgBigSerial53", "PgBigSerial64"])
/** Local names the generated mapper and input schema declare themselves; a column called one of these would shadow them. */
const reservedProperties = new Set(["row", "ok", "err", "corrupt", "record", "issues", "value", "all"])
const listableTags = new Set(["text", "enum", "integer", "number", "boolean"])

const kindOf = (column: Column): ColumnKind => {
  if (column.enumValues !== undefined && column.enumValues.length > 0) return { tag: "enum", values: column.enumValues }
  if (column.dataType === "string") return { tag: "text" }
  if (column.dataType === "number") return integerTypes.has(column.columnType) ? { tag: "integer" } : { tag: "number" }
  if (column.dataType === "boolean") return { tag: "boolean" }
  if (column.dataType === "date") return { tag: "timestamp" }
  if (column.dataType === "json") return { tag: "json" }
  if (column.dataType === "array") {
    const base = (column as Column & { readonly baseColumn?: Column }).baseColumn
    const item = base === undefined ? undefined : kindOf(base)
    return item !== undefined && listableTags.has(item.tag) ? { tag: "list", item } : { tag: "opaque" }
  }
  return { tag: "opaque" }
}

const modelOf = (property: string, column: Column): ColumnModel => {
  if (!identifier.test(property)) throw new Error(`column key ${JSON.stringify(property)} is not an identifier; rename it in the table definition`)
  if (reservedProperties.has(property)) throw new Error(`column key "${property}" clashes with a name the generated code declares; rename it in the table definition`)
  const generatedByDatabase =
    serialTypes.has(column.columnType) || column.generated !== undefined || (column.primary && column.hasDefault)
  return {
    property,
    kind: kindOf(column),
    nullable: !column.notNull,
    defaulted: column.hasDefault,
    generated: generatedByDatabase,
  }
}

/** The shape of the table every generator works from; refuses a table the generated stores could not keep consistent. */
export const describeTable = (table: PgTable): TableModel => {
  const tableName = getTableName(table)
  const entries = Object.entries(getTableColumns(table))
  const version = entries.find(([property]) => property === "version")?.[1]
  if (version === undefined || !integerTypes.has(version.columnType) || !version.notNull) {
    throw new Error(
      `table "${tableName}" needs a \`version\` integer column (not null, default 0): the generated stores use it for optimistic concurrency`,
    )
  }
  if (getTableConfig(table).primaryKeys.length > 0) {
    throw new Error(`table "${tableName}" has a composite primary key; the generator needs a single primary key column`)
  }
  const primary = entries.filter(([, column]) => column.primary)
  const [keyEntry] = primary
  if (keyEntry === undefined || primary.length > 1) {
    throw new Error(`table "${tableName}" needs exactly one primary key column, found ${primary.length}`)
  }
  const columns = entries.filter(([property]) => property !== "version").map(([property, column]) => modelOf(property, column))
  const key = columns.find(({ property }) => property === keyEntry[0])
  if (key === undefined || (key.kind.tag !== "text" && key.kind.tag !== "integer" && key.kind.tag !== "number")) {
    throw new Error(`the primary key of "${tableName}" must be a text or numeric column`)
  }
  return { tableName, key, columns }
}

/** The TypeScript type a column has in the domain; timestamps travel as ISO strings so a request payload stays plain JSON. */
export const domainType = ({ kind, nullable }: Pick<ColumnModel, "kind" | "nullable">): string => {
  const base = kindType(kind)
  return nullable && base !== "unknown" ? `${base} | null` : base
}

const kindType = (kind: ColumnKind): string => {
  switch (kind.tag) {
    case "text":
    case "timestamp":
      return "string"
    case "enum":
      return kind.values.map((value) => JSON.stringify(value)).join(" | ")
    case "integer":
    case "number":
      return "number"
    case "boolean":
      return "boolean"
    case "list": {
      const item = kindType(kind.item)
      return `readonly ${item.includes("|") ? `(${item})` : item}[]`
    }
    case "json":
    case "opaque":
      return "unknown"
  }
}
