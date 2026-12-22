import type { Emitter } from "./context.ts"

export const emitPgStore: Emitter = ({ header, names, table, tableExport, tableModule, domainModule }) => {
  const { pascal, camel } = names
  const key = table.key.property
  const tbl = tableExport
  return `${header}

import { err, ok } from "@pure-fp-backend/framework"
import { and, eq } from "drizzle-orm"
import { combineHandlers, type Handlers } from "@pure-fp-backend/framework/runtime"
import { dbHandler, query, type Database, type Tx } from "@pure-fp-backend/framework/db"
import { writeOutbox } from "@pure-fp-backend/framework/adapters/pg"
import { ${tbl} } from "${tableModule}"
import type { ${pascal} } from "${domainModule}"
import { ${camel}FromRow, ${camel}ToRow, valueOrThrow } from "./mapper.ts"
import { Load${pascal}, Save${pascal} } from "./requests.ts"

// TODO: \`writeOutbox\` still types \`aggregatetype\` as "order" | "stock"; drop this cast once it accepts any string.
const aggregatetype = "${camel}" as Parameters<typeof writeOutbox>[1]["aggregatetype"]

const currentVersion = async (tx: Tx, ${key}: ${pascal}["${key}"]): Promise<number> => {
  const [row] = await tx.rows(query.select({ version: ${tbl}.version }).from(${tbl}).where(eq(${tbl}.${key}, ${key})))
  return row?.version ?? 0
}

/**
 * ${pascal}s in Postgres, with the same behaviour as \`memory${pascal}Store\`. Every call runs through \`dbHandler\`, so a
 * repeated idempotency key returns the first call's result. \`Load\` rejects on a corrupt row (an infrastructure
 * fault the runtime retries and reports as \`Unavailable\`), never a domain outcome.
 */
export const pg${pascal}Store = (database: Database): Handlers =>
  combineHandlers(
    dbHandler(Load${pascal}, database, async ({ ${key} }, tx) => {
      const [row] = await tx.rows(query.select().from(${tbl}).where(eq(${tbl}.${key}, ${key})))
      if (row === undefined) return ok({ ${camel}: undefined, version: 0 })
      return ok({ ${camel}: valueOrThrow(${camel}FromRow(row)), version: row.version })
    }),
    dbHandler(Save${pascal}, database, async ({ ${camel}, expectedVersion, events }, tx, { idempotencyKey }) => {
      const row = ${camel}ToRow(${camel}, expectedVersion + 1)
      // Version 0 means "must not exist yet"; anything else must still be at the version the caller loaded.
      const written =
        expectedVersion === 0
          ? await tx.rows(query.insert(${tbl}).values(row).onConflictDoNothing().returning({ version: ${tbl}.version }))
          : await tx.rows(
              query
                .update(${tbl})
                .set(row)
                .where(and(eq(${tbl}.${key}, ${camel}.${key}), eq(${tbl}.version, expectedVersion)))
                .returning({ version: ${tbl}.version }),
            )
      if (written.length === 0) {
        return err({ tag: "VersionConflict", expected: expectedVersion, actual: await currentVersion(tx, ${camel}.${key}) })
      }
      await writeOutbox(tx, { aggregatetype, aggregateid: String(${camel}.${key}), aggregateVersion: row.version, idempotencyKey, events })
      return ok({ version: row.version })
    }),
  )
`
}
