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

### The consumer and the inbox

The `consumer` role (`node main.ts --role=consumer`, which also needs `DATABASE_URL` and `KAFKA_BROKERS`) reads `cart.checked_out` in the consumer group `orders` and places an order for each event with the `orders.place` workflow. The `all` role includes it when `KAFKA_BROKERS` is set. A new group starts from the beginning of the topic.

The framework's entry point is `kafkaConsumer` in `app/consumers/kafka.ts`. It takes a topic, a Standard Schema for the message, a workflow and a function from the validated message to the workflow's input. The broker-agnostic part is `handleMessage` in `app/consumers/consume.ts`: it validates the payload and runs the workflow, and answers `done`, `retry` or `dead`.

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
KAFKA_BROKERS=localhost:59092 DATABASE_URL=postgres://pfb:pfb@127.0.0.1:55432/pfb node main.ts --role=consumer
```

The broker tests need the broker and a migrated database: `KAFKA_BROKERS=localhost:59092 DATABASE_URL=... pnpm test:brokers`. Each run names its topics and groups with a run id of its own and deletes them afterwards.
