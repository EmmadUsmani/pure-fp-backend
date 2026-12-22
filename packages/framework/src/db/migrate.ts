import { PgMigrator } from "@effect/sql-pg"
import { Effect, FileSystem, Path } from "effect"
import { Migrator, SqlClient } from "effect/sql"

/** The framework's own migrations (`processed_requests`, the outbox and the `workflow` schema), shipped with the package. */
export const frameworkMigrationsDirectory = new URL("../../migrations", import.meta.url).pathname

/** Each set of migrations numbers itself from 0000, so each is recorded in a table of its own. */
const frameworkMigrationsTable = "pfb_framework_migrations"

const statementBreakpoint = "--> statement-breakpoint"

/**
 * Loads the `<index>_<name>.sql` files drizzle-kit writes. The Postgres wire protocol runs one
 * statement per query, so each file is split on the breakpoints drizzle-kit puts between statements.
 */
const drizzleKitLoader = (directory: string): Migrator.Loader<FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const files = (yield* fs.readDirectory(directory)).filter((file) => file.endsWith(".sql"))
    const entries = yield* Effect.forEach(files, (file) =>
      Effect.map(fs.readFileString(path.join(directory, file)), (text) => {
        const statements = text.split(statementBreakpoint)
        const apply = Effect.flatMap(SqlClient.SqlClient, (sql) =>
          Effect.forEach(statements, (statement) => sql.unsafe(statement), { discard: true }),
        )
        return [file.replace(/\.sql$/, ""), apply] as const
      }),
    )
    return yield* Migrator.fromRecord(Object.fromEntries(entries))
  }).pipe(
    Effect.mapError((cause) => new Migrator.MigrationError({ kind: "Failed", cause, message: "load failed" })),
  )

/**
 * Applies the pending migrations: the framework's first, then the app's (`appMigrationsDirectory`, recorded in
 * Effect's default table). Needs `NodeServices` for the file system and `PgClient` for the database.
 */
export const migrate = (appMigrationsDirectory: string | undefined) =>
  Effect.gen(function* () {
    yield* PgMigrator.run({ loader: drizzleKitLoader(frameworkMigrationsDirectory), table: frameworkMigrationsTable })
    if (appMigrationsDirectory !== undefined) yield* PgMigrator.run({ loader: drizzleKitLoader(appMigrationsDirectory) })
  })
