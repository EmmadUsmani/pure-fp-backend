import { eq, lt } from "drizzle-orm"
import type { Result } from "../../core/result.ts"
import type { RequestDefinition } from "../../core/workflow/index.ts"
import { handler, type HandlerContext, type Handlers } from "../runtime/handler.ts"
import type { Database, Tx } from "./database.ts"
import { processedRequests } from "./processedRequests.ts"
import { query } from "./query.ts"

/** An adapter that works through a transaction: it sees `tx` and nothing else of the database. */
export type DbRun<Payload, E, A> = (payload: Payload, tx: Tx, context: HandlerContext) => Promise<Result<E, A>>

const isStoredResult = (value: unknown): value is Result<unknown, unknown> =>
  typeof value === "object" && value !== null && "ok" in value && typeof value.ok === "boolean"

/**
 * Like `handler`, but runs `run` in one transaction together with the framework's request dedup:
 * the first call with an idempotency key runs `run` and stores its `Result` with its writes, and any
 * later call with the same key returns the stored `Result` without running `run`. A rejection from
 * `run` rolls back both, so the retry runs again. A domain `err` rolls back `run`'s writes (an
 * adapter never has to undo a half-applied change) and is then stored on its own, so a retry gets the
 * same `err`.
 */
export const dbHandler = <Type extends string, Payload, E, A>(
  definition: RequestDefinition<Type, Payload, E, A>,
  database: Database,
  run: DbRun<Payload, E, A>,
): Handlers =>
  handler(definition, async (payload, context) => {
    try {
      return await database.transaction(async (tx) => {
        const key = context.idempotencyKey
        // A concurrent duplicate waits here for the first transaction to commit or roll back.
        const claimed = await tx.rows(
          query
            .insert(processedRequests)
            .values({ idempotencyKey: key, requestType: definition.type })
            .onConflictDoNothing()
            .returning({ key: processedRequests.idempotencyKey }),
        )
        if (claimed.length === 0) return await storedResult<E, A>(tx, key)
  
        const result = await run(payload, tx, context)
        if (!result.ok) throw new DomainFailure(result)
        await tx.execute(query.update(processedRequests).set({ result }).where(eq(processedRequests.idempotencyKey, key)))
        return result
      })
    } catch (thrown) {
      if (!(thrown instanceof DomainFailure)) throw thrown
      return await storeFailure<E, A>(database, definition.type, context.idempotencyKey, thrown.result as Result<E, A>)
    }
  })

/** Carries a domain `err` out of the transaction so its writes roll back. */
class DomainFailure extends Error {
  readonly result: Result<unknown, unknown>
  // No parameter property: Node strips types without transforming them, so `node main.ts` rejects one.
  constructor(result: Result<unknown, unknown>) {
    super("domain failure")
    this.result = result
  }
}

/** Records a domain `err` after its transaction rolled back; a concurrent duplicate's stored result wins. */
const storeFailure = <E, A>(database: Database, requestType: string, key: string, result: Result<E, A>) =>
  database.transaction(async (tx) => {
    const inserted = await tx.rows(
      query
        .insert(processedRequests)
        .values({ idempotencyKey: key, requestType, result })
        .onConflictDoNothing()
        .returning({ key: processedRequests.idempotencyKey }),
    )
    return inserted.length === 0 ? await storedResult<E, A>(tx, key) : result
  })

const storedResult = async <E, A>(tx: Tx, key: string): Promise<Result<E, A>> => {
  const [stored] = await tx.rows(
    query.select({ result: processedRequests.result }).from(processedRequests).where(eq(processedRequests.idempotencyKey, key)),
  )
  if (!isStoredResult(stored?.result)) throw new Error(`processed_requests row ${key} holds no Result`)
  return stored.result as Result<E, A>
}

/** Deletes the dedup rows created before `olderThan`; returns how many. */
export const cleanupProcessedRequests = (database: Database, olderThan: Date): Promise<number> =>
  database.transaction((tx) => tx.execute(query.delete(processedRequests).where(lt(processedRequests.createdAt, olderThan))))
