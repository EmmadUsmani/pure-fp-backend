import { createHash } from "node:crypto"
import { sql } from "drizzle-orm"
import { query, type Tx } from "../../app/db/index.ts"
import { outbox } from "./schema/index.ts"

/** A UUID-shaped (version 8) id derived from `key`, formatted like the runtime's `NewId`. */
const idFromKey = (key: string): string => {
  const hex = createHash("sha256").update(key).digest("hex")
  const variant = ((Number.parseInt(hex.charAt(16), 16) & 0x3) | 0x8).toString(16)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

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
