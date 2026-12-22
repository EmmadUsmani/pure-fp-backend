import { PgClient } from "@effect/sql-pg"
import { Deferred, Effect, Queue, Redacted } from "effect"
import { claimBatch, markSent } from "../../adapters/pg/outboxReader.ts"
import { defaultDatabaseUrl, type Database } from "@pure-fp-backend/framework/db"
import type { EventBus, OutboxEvent } from "./eventBus.ts"

/** The Postgres channel the trigger in `adapters/pg/migrations` notifies when outbox rows are inserted. */
const channel = "outbox"

export type RelayOptions = {
  readonly database: Database
  readonly bus: EventBus
  /** Rows claimed and published per transaction. Default 100. */
  readonly batchSize?: number
  /** How long `start` waits for a notification before it looks for unsent rows anyway. Default 1000. */
  readonly pollIntervalMillis?: number
  /** Where `start` listens for notifications. Default `DATABASE_URL`, then the local development database. */
  readonly url?: string
}

export type Relay = {
  /**
   * Publishes one batch and marks it sent, in a single transaction, and returns how many events were published.
   *
   * Events go out in order and the batch stops at the first rejected publish: the events before it are marked
   * sent, the rest stay unsent for the next run. A crash after a publish but before the commit leaves its row
   * unsent, so the next run publishes it again. That window is why publishing is at-least-once and consumers
   * deduplicate on `event.id`.
   *
   * Rows are claimed with `FOR UPDATE SKIP LOCKED`, so two relays never publish a row at the same time. Order
   * is kept across the batches of one relay; concurrent relays interleave their batches.
   */
  runOnce(): Promise<number>
  /**
   * Runs until `stop`: drains the unsent rows, then waits for a `NOTIFY outbox` or the poll interval, and drains
   * again. Resolves once stopped. A failed run (database unreachable) is retried after the poll interval.
   * A relay runs once: `start` after `stop` resolves at once.
   */
  start(): Promise<void>
  /** Lets the run in progress finish, closes the listener and resolves once `start` has returned. */
  stop(): Promise<void>
}

/** Publishes the events in order and returns those the bus accepted: everything before the first rejection. */
const publishInOrder = async (bus: EventBus, events: readonly OutboxEvent[]): Promise<readonly OutboxEvent[]> => {
  const published: OutboxEvent[] = []
  for (const event of events) {
    try {
      await bus.publish(event)
    } catch {
      break
    }
    published.push(event)
  }
  return published
}

export const createRelay = ({
  database,
  bus,
  batchSize = 100,
  pollIntervalMillis = 1000,
  url = process.env.DATABASE_URL ?? defaultDatabaseUrl,
}: RelayOptions): Relay => {
  const runOnce = () =>
    database.transaction(async (tx) => {
      const published = await publishInOrder(bus, await claimBatch(tx, batchSize))
      if (published.length > 0) await markSent(tx, published.map(({ id }) => id))
      return published.length
    })

  const stopped = Effect.runSync(Deferred.make<void>())
  const isStopped = Deferred.isDone(stopped)
  const pause = Effect.raceFirst(Effect.sleep(pollIntervalMillis), Deferred.await(stopped))

  /** Runs batches until one publishes nothing. */
  const drain = (): Effect.Effect<void, unknown> =>
    Effect.gen(function* () {
      const published = yield* Effect.tryPromise(runOnce)
      if (published > 0 && !(yield* isStopped)) yield* drain()
    })

  /** Listens before the first drain, so a row inserted while draining still wakes the next wait. */
  const listenAndDrain = Effect.gen(function* () {
    const notifications = yield* (yield* PgClient.PgClient).listen(channel)
    while (!(yield* isStopped)) {
      yield* drain()
      yield* Effect.raceFirst(Queue.take(notifications), pause)
    }
  })

  const supervise = Effect.gen(function* () {
    while (!(yield* isStopped)) {
      yield* Effect.scoped(listenAndDrain).pipe(Effect.catch(() => pause))
    }
  }).pipe(Effect.provide(PgClient.layer({ url: Redacted.make(url) })))

  let running: Promise<void> | undefined

  return {
    runOnce,
    start: () => (running ??= Effect.runPromise(supervise)),
    stop: async () => {
      await Effect.runPromise(Deferred.succeed(stopped, undefined))
      await running
    },
  }
}
