import { NodeServices } from "@effect/platform-node"
import { PgClient } from "@effect/sql-pg"
import { Effect, Layer, ManagedRuntime, Redacted } from "effect"
import { SqlClient } from "effect/sql"
import { execute, rows } from "./bridge.ts"
import { migrate } from "./migrate.ts"
import type { DrizzleQuery, DrizzleStatement } from "./statement.ts"

export const defaultDatabaseUrl = "postgres://pfb:pfb@127.0.0.1:55432/pfb"

/** The only handle an adapter gets: queries run inside one transaction, on its one connection. */
export type Tx = {
  /** A SELECT, or an INSERT/UPDATE/DELETE with `.returning()`. Values are as the driver decodes them. */
  rows<R>(query: DrizzleQuery<R>): Promise<readonly R[]>
  /** An INSERT/UPDATE/DELETE without RETURNING: the number of affected rows. */
  execute(query: DrizzleStatement): Promise<number>
}

export type Database = {
  /** Commits when `work` resolves; rolls back, and rethrows, when it throws or rejects. */
  transaction<A>(work: (tx: Tx) => Promise<A>): Promise<A>
  /** Applies the pending migrations: the framework's, then the app's (`migrations` of `createDatabase`). */
  migrate(): Promise<void>
  close(): Promise<void>
}

/** A rejection from `work`, wrapped so it can be told apart from a failure of the database itself. */
class WorkFailed {
  readonly cause: unknown
  constructor(cause: unknown) {
    this.cause = cause
  }
}

export type DatabaseOptions = {
  readonly url: string
  /** The app's drizzle-kit migrations folder, applied after the framework's own. */
  readonly migrations?: string
}

export const createDatabase = ({ url, migrations }: DatabaseOptions): Database => {
  const runtime = ManagedRuntime.make(
    Layer.merge(PgClient.layer({ url: Redacted.make(url) }), NodeServices.layer),
  )

  const transaction = <A>(work: (tx: Tx) => Promise<A>): Promise<A> =>
    runtime
      .runPromise(
        Effect.flatMap(SqlClient.SqlClient, (sql) =>
          sql.withTransaction(
            Effect.gen(function* () {
              // The context built by `withTransaction` carries the transaction's connection.
              const run = Effect.runPromiseWith(yield* Effect.context<SqlClient.SqlClient>())
              const tx: Tx = {
                rows: (query) => run(rows(query)),
                execute: (query) => run(execute(query)),
              }
              return yield* Effect.tryPromise({ try: () => work(tx), catch: (cause) => new WorkFailed(cause) })
            }),
          ),
        ),
      )
      .catch((failure: unknown) => {
        throw failure instanceof WorkFailed ? failure.cause : failure
      })

  return {
    transaction,
    migrate: async () => {
      await runtime.runPromise(migrate(migrations))
    },
    close: () => runtime.dispose(),
  }
}
