import type { PgConnection } from "@effect/sql-pg"
import { Column, getTableName, is, type Query } from "drizzle-orm"
import * as drizzleUtils from "drizzle-orm/utils"
import { Effect } from "effect"
import { SqlClient } from "effect/sql"
import type { SqlError } from "effect/sql/SqlError"

/** Any Drizzle builder that compiles to SQL; `rows` also needs its result type (`_.result`). */
export type DrizzleStatement = { toSQL(): Query }
export type DrizzleQuery<R> = DrizzleStatement & { readonly _: { readonly result: readonly R[] } }

/*
 * Drizzle never executes anything here (see `query.ts`): it only compiles SQL, and the Effect SqlClient
 * runs it. Drizzle's own row mapping is skipped, so values are whatever @effect/sql-pg decodes by type OID:
 * jsonb is parsed, timestamptz is a Date, int4 a number, int8 (`count(*)`) a bigint and uuid/numeric
 * strings. Cast in SQL (`count(*)::int`) when a column's Drizzle type differs from the driver's.
 *
 * The positional mapping below depends on these Drizzle 0.45 internals (pinned in package.json):
 *   - `orderSelectedFields` in `drizzle-orm/utils`: exists at runtime, stripped from the typings (@internal);
 *   - a select builder's `_.config.fields` and `joinsNotNullableMap`;
 *   - an insert/update/delete builder's `config.returning`.
 * The result of every query is checked against its SQL select list by the tests in test/pg/bridge.test.ts.
 */
type Leaf = { readonly path: readonly string[]; readonly field: unknown }
type Internals = {
  readonly config?: { readonly returning?: readonly Leaf[] }
  readonly _: { readonly config?: { readonly fields?: unknown } }
  readonly joinsNotNullableMap?: Readonly<Record<string, boolean>>
}

const orderSelectedFields = (drizzleUtils as unknown as { orderSelectedFields: (fields: unknown) => readonly Leaf[] })
  .orderSelectedFields

/** The positional order of a query's SELECT list or RETURNING list. */
const layout = ({ config, _ }: Internals): readonly Leaf[] => config?.returning ?? orderSelectedFields(_.config?.fields)

/**
 * Rebuilds Drizzle's (possibly nested) result object from a positional row, as Drizzle's own row mapper
 * does. A joined table whose columns are all NULL on the nullable side of an outer join becomes `null`.
 */
const nest = (internals: Internals, row: readonly unknown[]): unknown => {
  const result: Record<string, unknown> = {}
  const nullable = internals.joinsNotNullableMap ?? {}
  const tableOfNullGroup = new Map<string, string | false>()
  layout(internals).forEach(({ path, field }, index) => {
    const parent = path.slice(0, -1).reduce<Record<string, unknown>>((object, key) => {
      object[key] ??= {}
      return object[key] as Record<string, unknown>
    }, result)
    parent[path[path.length - 1]!] = row[index]
    if (path.length === 2 && is(field, Column)) {
      const table = getTableName(field.table)
      const seen = tableOfNullGroup.get(path[0]!)
      tableOfNullGroup.set(path[0]!, row[index] === null && (seen === undefined || seen === table) ? table : false)
    }
  })
  for (const [group, table] of tableOfNullGroup) {
    if (table !== false && nullable[table] === false) result[group] = null
  }
  return result
}

const statement = (builder: DrizzleStatement) => {
  const { sql, params } = builder.toSQL()
  return Effect.map(SqlClient.SqlClient, (client) => client.unsafe(sql, params))
}

/** SELECT or `.returning()`, on the ambient SqlClient (joins an enclosing `withTransaction`). */
export const rows = <R>(builder: DrizzleQuery<R>): Effect.Effect<readonly R[], SqlError, SqlClient.SqlClient> =>
  statement(builder).pipe(
    Effect.flatMap((prepared) => prepared.values),
    Effect.map((values) => values.map((row) => nest(builder as unknown as Internals, row) as R)),
  )

/**
 * INSERT / UPDATE / DELETE without RETURNING: the affected-row count, read from the command tag.
 * `raw` is typed `unknown`; for @effect/sql-pg it is a `PgConnection.Result`.
 */
export const execute = (builder: DrizzleStatement): Effect.Effect<number, SqlError, SqlClient.SqlClient> =>
  statement(builder).pipe(
    Effect.flatMap((prepared) => prepared.raw),
    Effect.map((result) => (result as PgConnection.Result).rowCount),
  )
