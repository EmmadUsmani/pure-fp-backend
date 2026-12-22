import { asc, inArray, isNull, sql } from "drizzle-orm"
import { query, type Tx } from "@pure-fp-backend/framework/db"
import type { OutboxEvent } from "../../app/relay/eventBus.ts"
import { outbox } from "@pure-fp-backend/framework/adapters/pg"

/**
 * Locks and returns up to `limit` unsent rows, oldest first. `SKIP LOCKED` leaves rows another relay holds to
 * that relay, so two relays never publish the same row at the same time; the locks last until `tx` ends.
 */
export const claimBatch = (tx: Tx, limit: number): Promise<readonly OutboxEvent[]> =>
  tx.rows(
    query
      .select({
        id: outbox.id,
        aggregatetype: outbox.aggregatetype,
        aggregateid: outbox.aggregateid,
        type: outbox.type,
        payload: outbox.payload,
      })
      .from(outbox)
      .where(isNull(outbox.sentAt))
      .orderBy(asc(outbox.createdAt), asc(outbox.id))
      .limit(limit)
      .for("update", { skipLocked: true }),
  )

/** Marks the rows with these ids as sent. `ids` must not be empty. */
export const markSent = (tx: Tx, ids: readonly string[]): Promise<number> =>
  tx.execute(query.update(outbox).set({ sentAt: sql`now()` }).where(inArray(outbox.id, [...ids])))
