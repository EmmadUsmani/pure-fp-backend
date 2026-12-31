# 5. The outbox is the only way events leave

An event that describes a change must not be published unless the change committed, and a committed change must not lose its event. A database transaction and a broker publish cannot be made atomic together, so the repo never tries: events leave through an **outbox**, and events come in through an **inbox**.

## The outbox

When an adapter saves an order or a stock item, the same transaction inserts the events as rows in the `outbox` table ([`outboxWriter.ts`](../../packages/framework/src/outbox/outboxWriter.ts), [`schema.ts`](../../packages/framework/src/outbox/schema.ts)). The row layout is Debezium's outbox layout: `id`, `aggregatetype`, `aggregateid`, `type`, `payload`, plus `created_at` and `sent_at`.

```ts
// src/modules/orders/db.ts, inside SaveOrder
const written = ... // the conditional insert or update
if (written.length === 0) return err({ tag: "VersionConflict", ... })
await writeOutbox(tx, { aggregatetype: "order", aggregateid: order.id, idempotencyKey, events })
```

If the save conflicts or the transaction rolls back, no row exists. If it commits, the row exists. There is no window in which the order changed and the event is missing, or the reverse.

The event ids come from the step's idempotency key (`outboxEventId(key, index)`), so a retry of the same step writes the same ids, and `ON CONFLICT DO NOTHING` makes it a no-op.

A **relay** publishes the rows ([`packages/framework/src/outbox/relay.ts`](../../packages/framework/src/outbox/relay.ts)). `runOnce` opens a transaction, claims the oldest unsent rows with `FOR UPDATE SKIP LOCKED` ([`outboxReader.ts`](../../packages/framework/src/outbox/outboxReader.ts)), publishes them in order to an `EventBus`, stops at the first rejection, and marks the ones that were accepted sent. The relay is woken by a Postgres `NOTIFY` that a trigger sends when rows are inserted (in the framework's [`0000_framework_baseline.sql`](../../packages/framework/migrations/0000_framework_baseline.sql)), and polls as a fallback.

The Kafka bus publishes to `<aggregatetype>.events` keyed by the aggregate id, so one aggregate's events stay in order on one partition ([brokers](../brokers.md)).

### What the guarantee is

Publishing is **at least once**. If the relay publishes a row and dies before it commits `sent_at`, the next run publishes it again. That window cannot be closed, only handled: consumers deduplicate on the event id (`event.id`, the `event-id` header on Kafka). Order is kept per aggregate for one relay; concurrent relays never take the same row at the same time but interleave their batches, so run one relay per outbox when order matters. The [relay model](../models.md#relay-packagesframeworksrcoutboxrelaytlats) checks both properties.

## The inbox

The mirror image: a consumer receives a message at least once, and applying it twice must not matter. The usual solution is an inbox table keyed by message id. This repo gets the same effect without a table of its own, because the framework already makes every step idempotent.

[`handleMessage`](../../packages/framework/src/consumers/consume.ts) validates the payload and runs the consumer's workflow with the workflow id `msg:<message id>`. Every step's idempotency key derives from that id. A redelivered message replays the same keys, and the dedup the framework already has answers each step with its stored result instead of repeating it:

- Postgres writes go through [`dbHandler`](../../packages/framework/src/dedup/dbHandler.ts). It inserts a row into `processed_requests` keyed by the idempotency key in the same transaction as the write (`ON CONFLICT DO NOTHING`). If the row already exists, it returns the stored `Result` without running the write.
- External calls carry the key to the provider ([4. Ports and adapters](4-ports-and-adapters.md)).

So the message id is the inbox key, and the mapping from message id to workflow id is the inbox. The id is the broker's stable one: Kafka's `event-id` header (or `topic:partition:offset`), RabbitMQ's `messageId` (or a SHA-256 of the body). [`handleMessage`](../../packages/framework/src/consumers/consume.ts) answers `done`, `retry` or `dead`, and the broker adapters turn that into a commit, a redelivery or a dead-letter ([brokers](../brokers.md#commit-and-dead-letter-rules)).

## Same mechanism for workflow steps

A durable workflow's own database step is handled the same way. The app write, the outbox row and the `processed_requests` row commit in one app-database transaction, and the result is then appended to the workflow's history in a separate step. A crash between the two re-runs the request, and the dedup row turns the re-run into a no-op. This is the `crashBeforeRecord` case that [the checkout model](../models.md) explores. Correctness never depends on the workflow store and the app database being the same database ([`separateDatabase.test.ts`](../../packages/framework/src/workflow-store/db/separateDatabase.pg.test.ts) runs them apart).

## A trace: the relay dies after publishing

1. `SaveOrder` commits the order and an `OrderPaid` outbox row in one transaction.
2. The relay claims the row, publishes it to Kafka and the broker acknowledges it.
3. The relay process dies before `markSent` commits. The row is still unsent.
4. A new relay claims the row and publishes it again.
5. The consumer sees the same event id twice. Its dedup answers the second from the first, and the effect happens once.

The [simulation](../simulation.md) injects exactly this death (the relay dies between publishing and marking), and the relay model explores it with a `crash` action. Without the consumer's dedup, both fail.

## Limits

- Delivery is at least once plus idempotency, never exactly once. "Exactly once" is a property of the whole path, and it holds only because each step is idempotent.
- A publisher that can send the same event twice on purpose must reuse the id, or the consumer treats the two as different. The RabbitMQ SHA-256 fallback has the opposite risk: two distinct messages with identical bodies count as one.
- `processed_requests` rows are removed after seven days by a scheduled workflow, `maintenance.cleanupProcessedRequests` ([`src/modules/maintenance/workflows.pure.ts`](../../src/modules/maintenance/workflows.pure.ts)). A redelivery older than that is not deduplicated.
- The outbox is a Postgres feature of this repo. The in-memory backend records events but has no relay.

## In the code

- [`packages/framework/src/outbox/outboxWriter.ts`](../../packages/framework/src/outbox/outboxWriter.ts), [`packages/framework/src/outbox/outboxReader.ts`](../../packages/framework/src/outbox/outboxReader.ts), [`packages/framework/src/outbox/relay.ts`](../../packages/framework/src/outbox/relay.ts)
- [`packages/framework/src/dedup/dbHandler.ts`](../../packages/framework/src/dedup/dbHandler.ts), [`packages/framework/src/consumers/consume.ts`](../../packages/framework/src/consumers/consume.ts)
- Tests: [`src/app/db/relay.pg.test.ts`](../../src/app/db/relay.pg.test.ts), [`src/app/roles/consume.test.ts`](../../src/app/roles/consume.test.ts)
- Next: [6. The build enforces purity](6-enforced-purity.md).
