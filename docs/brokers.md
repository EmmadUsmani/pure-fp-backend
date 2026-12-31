# Brokers

The application talks to message brokers in two directions, and the principles are the same for each. Commands come in through the receiver's API; events go out through the owner's own stream (its outbox, published by the relay). Consuming another service's published topic is fine: that is that service's stream, read by whoever cares.

## Kafka

### Topics and who owns them

| Topic | Owner | Key | What it carries |
| --- | --- | --- | --- |
| `order.events` | this application | order id | the order's outbox events (`OrderPlaced`, `OrderPaid`, ...) |
| `stock.events` | this application | SKU | the stock outbox events |
| `cart.checked_out` | the cart service | cart id | `{ cartId, lines: [{ sku, quantity, unitPriceCents }] }`, one event per checkout |
| `cart.checked_out.dead-letter` | this application | as the original | messages from `cart.checked_out` that could not be processed |

The relay publishes each outbox row to `<aggregatetype>.events`, keyed by the aggregate id, so one aggregate's events stay in order on one partition. The event is the value, as JSON, and its id travels in the `event-id` header. A publish resolves once the broker has acknowledged it; a rejection leaves the row unsent and the relay tries again. Publishing is at-least-once: a crash after the broker accepted an event but before the row was marked sent publishes it again, so consumers deduplicate on `event-id`.

The relay publishes to Kafka when `KAFKA_BROKERS` is set (a comma-separated list of `host:port`) and only logs the events otherwise. Without `KAFKA_BROKERS` the application runs as before, in memory or on Postgres alone.

An order event's payload is the event itself plus `aggregateVersion`, the version the save gave the order (the optimistic-concurrency counter, one more than the save's `expectedVersion`). It is how the `web` role's live socket learns the exact version of each event: with `KAFKA_BROKERS` set, every `web` process reads `order.events` in a consumer group of its own, `live-<random>`, from the latest offset, and forwards each event to the sockets subscribed to its order (see [Live order status](live.md#where-events-come-from)). Stock events carry no version.

### The consumer and the inbox

The `consumer` role (`node src/app/main.ts --role=consumer`, which also needs `DATABASE_URL` and `KAFKA_BROKERS`) reads `cart.checked_out` in the consumer group `orders` and places an order for each event with the `orders.place` workflow. The `all` role includes it when `KAFKA_BROKERS` is set. A new group starts from the beginning of the topic.

The framework's entry point is `kafkaConsumer` in `packages/framework/src/consumers/kafka.ts`. It takes a topic, a Standard Schema for the message, a workflow and a function from the validated message to the workflow's input. The broker-agnostic part is `handleMessage` in `packages/framework/src/consumers/consume.ts`: it validates the payload and runs the workflow, and answers `done`, `retry` or `dead`.

There is no inbox table. The workflow runs with the workflow id `msg:<message id>`, and every step's idempotency key derives from that id. The framework already makes each step idempotent on its key (`dbHandler` and the `processed_requests` table for Postgres writes, the provider's own idempotency key for payments), so delivering the same message again repeats no effect: it replays the same keys and gets the stored answers. The mapping from message id to workflow id is the inbox key.

The message id is the `event-id` header when the message has one, and `<topic>:<partition>:<offset>` otherwise. A publisher that can send the same event twice should send the same `event-id` both times; that is what lets the consumer treat the second as the first.

### Commit and dead-letter rules

- A message is committed only after it is `done`, or `dead` and published to the dead-letter topic. Nothing is committed for a message that is being retried.
- `done`: the workflow finished, or ended with a domain error (an order the domain refused, say). The message was processed; retrying would only get the same answer. A refusal is logged.
- `retry`: the workflow crashed, or a step was `Unavailable`. The same message is handled again after a backoff (500 ms, doubling up to 10 s), before any message behind it on that partition, so the order within a partition is kept. After `maxAttempts` attempts (5 by default) the message is `dead`.
- `dead`: the message is not JSON, fails the schema, cannot be mapped to an input, or has used up its attempts. It is copied unchanged to `<topic>.dead-letter`, with headers `dead-letter-source` (`topic:partition:offset`) and `dead-letter-message-id`, and then committed, so it does not block the messages behind it. If the dead-letter publish itself fails, nothing is committed and the consumer reconnects and tries again.
- A graceful stop (SIGTERM) finishes the message in hand, commits what is done and leaves the group. A crash before the commit delivers the message again after the restart, and the inbox makes that harmless.

Messages are handled one at a time by default; `concurrency` allows messages of different partitions to run together, never two of the same partition.

### Running it

`docker compose up -d kafka` starts a single-node broker, reachable at `localhost:59092` from the host and `kafka:29092` from other containers. `docker compose up --build` runs the whole application including a `consumer` service and a `cart` service. The `cart` service is a simulated cart service: it owns `cart.checked_out` and publishes a random checkout every few seconds.

To run the simulator against a broker on the host:

```sh
KAFKA_BROKERS=localhost:59092 node simulators/cart.ts
```

`CART_INTERVAL_MILLIS` sets the time between events (default 3000). With a database running (`DATABASE_URL`, after `pnpm db:migrate`), start the consumer in another terminal and watch it place an order for each event:

```sh
KAFKA_BROKERS=localhost:59092 DATABASE_URL=postgres://pfb:pfb@127.0.0.1:55432/pfb node src/app/main.ts --role=consumer
```

The broker tests need the broker and a migrated database: `KAFKA_BROKERS=localhost:59092 DATABASE_URL=... pnpm test:brokers`. Each run names its topics and groups with a run id of its own and deletes them afterwards. The one test of the web role's live socket (`src/app/roles/live.brokers.test.ts`) uses the application's own `order.events` and `stock.events`, and removes them and its `live-` groups only if the test created them.

## RabbitMQ

A legacy warehouse system dispatches shipments and announces each one on a RabbitMQ exchange. This application is one of its consumers: it marks the matching order `shipped`.

```
 warehouse.events  (topic, owned by the warehouse)
        │  shipment.dispatched
        ▼
 orders.shipments  (quorum, durable, ours) ──reject, no requeue──▶ orders.shipments.dlx (fanout, ours) ──▶ orders.shipments.dead (ours)
        │
        ▼
 rabbitConsumer ─▶ handleMessage ─▶ orders.markShipped
```

### Who owns what

| Resource | Owner | What this application does with it |
| --- | --- | --- |
| Exchange `warehouse.events` and the messages published to it | the warehouse | Only checks that it exists. |
| Queue `orders.shipments`, bound to that exchange with the key `shipment.dispatched` | this application | Declares it (durable, quorum) and binds it. |
| Exchange `orders.shipments.dlx` and queue `orders.shipments.dead` | this application | Declares them. |

The producer's exchange is declared passively. A passive declare asks the broker "does this exist?" and fails if it does not; it never creates the exchange and never compares our idea of its settings with the real ones. Declaring it with a type and flags of our own would go wrong either way: if we got there first we would have created an exchange that is not ours, and the warehouse's own later declaration could then fail with a conflict. So starting the consumer before the warehouse has declared its exchange fails with `NOT_FOUND`, and nothing is created.

Binding our queue is an ordinary consumer's right: it adds a route to our queue and changes nothing the warehouse sees. The queue and the binding are durable, so they outlive the process, and messages published while no consumer is running wait in the queue.

The `consumer` role starts this consumer when `RABBITMQ_URL` is set, next to the Kafka one (the `all` role includes it under the same condition). If the warehouse's exchange does not exist yet, or the broker cannot be reached, the process does not exit: `startWhenPossible` logs the failure and tries again after 500 ms, doubling up to 10 seconds, until it succeeds.

### The message

Exchange `warehouse.events`, routing key `shipment.dispatched`, a JSON body:

```json
{ "orderId": "order-1", "shipmentId": "shipment-1", "dispatchedAt": "2026-01-01T00:00:00.000Z" }
```

Unknown fields are ignored. `orderId` and `shipmentId` must be non-empty strings, decided by the same constructors that guard the rest of the domain. The AMQP `messageId` property identifies the message.

### Delivery and the inbox

Delivery is at least once: a message can arrive again after a requeue, a restart or a re-publish. The consumer is `rabbitConsumer` in `packages/framework/src/consumers/rabbit.ts`. It uses the same `handleMessage` as the Kafka consumer, so the inbox is the same: the workflow runs as `msg:<message id>`, every step's idempotency key derives from that id, and a message that was already handled replays the stored answers instead of repeating its effects. `orders.markShipped` is also idempotent by itself: marking an order shipped with the same shipment again is a no-op.

The message id is the AMQP `messageId`. If a message has none, it is a SHA-256 of the body. That makes two different messages with byte-identical bodies the same message, so the second is skipped as a duplicate. A producer that can send the same body twice on purpose must set `messageId`.

`handleMessage` decides what happened to a message and the consumer turns that into an AMQP action:

| Outcome | Meaning | AMQP action |
| --- | --- | --- |
| `done` | Handled, including a domain error such as shipping an order that is not paid (logged, not retried). | `basic.ack` |
| `retry` | The workflow crashed or a step was `Unavailable`. | `basic.reject` with requeue |
| `dead` | The payload fails the schema, or the attempts are used up. | `basic.reject` without requeue: dead-lettered |

A body that is not JSON is dead-lettered without calling `handleMessage`.

**Attempts.** The queue is a quorum queue, which counts redeliveries: each time a message is requeued by `basic.reject` the broker increments its `x-delivery-count` header. The consumer passes `x-delivery-count + 1` to `handleMessage` as the attempt number, and `handleMessage` answers `dead` once `maxAttempts` (5 by default) is reached. Counting in the broker means the number survives restarts and is shared by every instance consuming the queue; an in-memory counter would reset on restart, and republishing with a counter header could lose or duplicate the message between the publish and the ack. `basic.nack` with requeue does not increment the count, which is why the consumer uses `basic.reject`. RabbitMQ 4 also applies its own delivery limit to quorum queues (20 by default); it is a backstop above `maxAttempts`, and a message over it is dead-lettered as well. Requeued messages return to the queue at once, with no delay between attempts beyond the retries the runtime makes inside one attempt.

**Prefetch.** Up to 10 unacknowledged messages are in flight per consumer, handled concurrently.

**Stopping.** `stop()` cancels the consumer, waits for the messages being handled to finish and be acknowledged, and closes the connection. Prefetched messages that were not started go back to the queue. A process that dies without stopping leaves its unacknowledged messages to be redelivered, which the inbox makes harmless.

### Dead letters

A dead-lettered message goes to `orders.shipments.dlx`, a fanout exchange, and from there to `orders.shipments.dead`, a durable queue with no consumer. The broker adds an `x-death` header (and `x-first-death-reason`) saying which queue it came from and why. Messages stay there until someone looks: inspect them, fix the cause, and either publish them to the warehouse's exchange again or drop them. The option `deadLetterExchange` names another exchange; it must be one this application owns.

### Running it

`docker compose up -d rabbitmq` starts the broker, reachable at `localhost:55672` from the host and `rabbitmq:5672` from other containers; `docker compose up --build` runs the whole application, whose `consumer` service reads `RABBITMQ_URL`.

`simulators/warehouse.ts` plays the warehouse. It declares `warehouse.events` and publishes one `ShipmentDispatched` per order id on the command line. The message id is `dispatch-<orderId>` and the shipment id `shipment-<orderId>`, so running it twice for an order sends the same message twice. Dispatch orders that are paid; an order in another state is logged as refused and the message is acknowledged. The simulator warns when a message is published while no queue is bound to the exchange, because RabbitMQ would otherwise drop it silently, so start the consumer first (once is enough: the queue and its binding are durable).

```sh
docker compose run --rm warehouse <orderId> [<orderId>...]
# or, against a broker on the host:
RABBITMQ_URL=amqp://pfb:pfb@localhost:55672 node simulators/warehouse.ts <orderId> [<orderId>...]
```

To run the consumer on the host, with a database (`DATABASE_URL`, after `pnpm db:migrate`) and the Kafka brokers the `consumer` role requires:

```sh
RABBITMQ_URL=amqp://pfb:pfb@localhost:55672 KAFKA_BROKERS=localhost:59092 DATABASE_URL=postgres://pfb:pfb@127.0.0.1:55432/pfb node src/app/main.ts --role=consumer
```

The broker tests need all three: `RABBITMQ_URL=... KAFKA_BROKERS=... DATABASE_URL=... pnpm test:brokers`. Every exchange and queue they create has a name prefixed with a run id of its own, and is deleted afterwards. They cover a dispatch shipping a paid order, the same message twice, an effect that is not idempotent happening once per message id, a domain error, malformed messages, a handler that fails twice and then succeeds, one that never succeeds, restarting the consumer, starting before the producer's exchange exists, and the consumer waiting for it.
