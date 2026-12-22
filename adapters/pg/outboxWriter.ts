import { idFromKey } from "@pure-fp-backend/framework/runtime"
import { sql } from "drizzle-orm"
import { query, type Tx } from "@pure-fp-backend/framework/db"
import { outbox } from "@pure-fp-backend/framework/adapters/pg"

/** The id of the `index`-th event written by the step with `idempotencyKey`: a retry computes the same ids. */
export const outboxEventId = (idempotencyKey: string, index: number): string => idFromKey(`${idempotencyKey}#${index}`)

type OutboxEvent = { readonly type: string }

/** The payload key that carries the aggregate's version once the event is applied; `adapters/kafka/orderEvents.ts` reads it by this name. */
const aggregateVersionKey = "aggregateVersion"

/**
 * Records `events` in the caller's transaction, so they commit or roll back with the domain write.
 * When the aggregate is versioned, `aggregateVersion` is the version this save gave it; each payload is the event
 * plus an `aggregateVersion` field with it, so a consumer knows which version of the aggregate the event produced.
 * Ids come from the step's idempotency key, so writing the same step twice cannot duplicate a row.
 * `created_at` is `now()` plus one microsecond per event (`now()` is fixed within a transaction), which
 * keeps the events of one save in order.
 */
export const writeOutbox = async (
  tx: Tx,
  { aggregatetype, aggregateid, aggregateVersion, idempotencyKey, events }: {
    readonly aggregatetype: "order" | "stock"
    readonly aggregateid: string
    readonly aggregateVersion?: number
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
          payload: aggregateVersion === undefined ? event : { ...event, [aggregateVersionKey]: aggregateVersion },
          createdAt: sql`now() + ${index}::int * interval '1 microsecond'`,
        })),
      )
      .onConflictDoNothing(),
  )
}
