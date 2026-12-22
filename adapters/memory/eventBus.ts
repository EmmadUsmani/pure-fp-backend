import type { EventBus, OutboxEvent } from "@pure-fp-backend/framework/relay"

export type MemoryEventBus = {
  readonly bus: EventBus
  /** Every event the bus accepted, in publish order; a repeated event appears again. */
  readonly published: () => readonly OutboxEvent[]
  /** The next `count` publishes reject, and record nothing. */
  readonly failNext: (count: number) => void
}

/** A bus that keeps what it is given, with a hook to make publishes fail. */
export const memoryEventBus = (): MemoryEventBus => {
  const log: OutboxEvent[] = []
  let failures = 0

  return {
    bus: {
      publish: async (event) => {
        if (failures > 0) {
          failures -= 1
          throw new Error("the memory event bus was told to fail this publish")
        }
        log.push(event)
      },
    },
    published: () => [...log],
    failNext: (count) => {
      failures = count
    },
  }
}
