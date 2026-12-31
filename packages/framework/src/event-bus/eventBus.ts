/** One row of the outbox, as the relay hands it to the bus. */
export type OutboxEvent = {
  /** The consumer's deduplication key: the same event can be published more than once. */
  readonly id: string
  readonly aggregatetype: string
  readonly aggregateid: string
  readonly type: string
  readonly payload: unknown
}

/**
 * Where the relay publishes events. Publishing is at-least-once: a rejection means "not published, retry",
 * and a resolved publish can still be repeated after a crash, so a consumer deduplicates on `event.id`.
 */
export type EventBus = {
  publish(event: OutboxEvent): Promise<void>
}
