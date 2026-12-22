import type { MemoryEventBus } from "@pure-fp-backend/framework/adapters/memory"
import type { OutboxEvent } from "@pure-fp-backend/framework/relay"

export type ConsumerFate = "applyAndAck" | "dieBeforeApplying" | "dieBeforeAck"

export type ConsumerOptions = {
  readonly bus: MemoryEventBus
  /** Skip an event whose id was already applied. Always true outside a negative control. */
  readonly dedup: boolean
  /** What happens to this delivery. */
  readonly fate: () => ConsumerFate
}

export type Consumer = {
  /** Handles the next delivery; resolves to false when the bus has nothing for it. A death rejects. */
  readonly step: () => Promise<boolean>
  /** Every event applied, in order. */
  readonly applied: () => readonly OutboxEvent[]
  /** How many deliveries it has acknowledged: its position in the bus. */
  readonly position: () => number
}

/**
 * Reads the bus from its last acknowledged position. Applying an event and recording its id in the inbox are one atomic
 * step, as they are in a database transaction; the acknowledgement is separate, so a death between them delivers the event
 * again, and only the inbox keeps the second delivery from applying twice.
 */
export const createConsumer = ({ bus, dedup, fate }: ConsumerOptions): Consumer => {
  const inbox = new Set<string>()
  const applied: OutboxEvent[] = []
  const cursor = { position: 0 }

  return {
    applied: () => [...applied],
    position: () => cursor.position,
    step: async () => {
      const event = bus.published()[cursor.position]
      if (event === undefined) return false
      const what = fate()
      if (what === "dieBeforeApplying") throw new Error(`the consumer died before applying ${event.id}`)
      if (!(dedup && inbox.has(event.id))) {
        applied.push(event)
        inbox.add(event.id)
      }
      if (what === "dieBeforeAck") throw new Error(`the consumer died before acknowledging ${event.id}`)
      cursor.position += 1
      return true
    },
  }
}
