import { idFromKey } from "../../app/runtime/builtins.ts"
import { sql } from "drizzle-orm"
import { query, type Tx } from "../../app/db/index.ts"
import { outbox } from "./schema/index.ts"

/** The id of the `index`-th event written by the step with `idempotencyKey`: a retry computes the same ids. */
export const outboxEventId = (idempotencyKey: string, index: number): string => idFromKey(`${idempotencyKey}#${index}`)

type OutboxEvent = { readonly type: string }

/**
 * Records `events` in the caller's transaction, so they commit or roll back with the domain write.
 * Ids come from the step's idempotency key, so writing the same step twice cannot duplicate a row.
 * `created_at` is `now()` plus one microsecond per event (`now()` is fixed within a transaction), which
 * keeps the events of one save in order.
 */
export const writeOutbox = async (
  tx: Tx,
  { aggregatetype, aggregateid, idempotencyKey, events }: {
    readonly aggregatetype: "order" | "stock"
    readonly aggregateid: string
    readonly idempotencyKey: string
    readonly events: readonly OutboxEvent[]
  },
): Promise<void> => {
  if (events.length === 0) return
  await tx.execute(
    query
      .insert(outbox)
      .values(
        events.map((event, index) => ({
          id: outboxEventId(idempotencyKey, index),
          aggregatetype,
          aggregateid,
          type: event.type,
          payload: event,
          createdAt: sql`now() + ${index}::int * interval '1 microsecond'`,
        })),
      )
      .onConflictDoNothing(),
  )
}
