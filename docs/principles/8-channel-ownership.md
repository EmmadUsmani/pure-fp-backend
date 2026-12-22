# 8. Every channel has one owner

Every API endpoint, topic, exchange and queue belongs to exactly one service. Only the owner decides its contract, and only the owner writes to it. Everyone else reads it, or calls it through its API.

## The rule

| Direction | Goes through | Owner |
|---|---|---|
| **Commands in** | the receiver's API (HTTP here) | the receiver |
| **Events out** | the producer's own stream (Kafka topic, RabbitMQ exchange) | the producer |
| **Reading another service's events** | a consumer group or queue *you* own, bound to *their* stream | you own the group or queue; they own the stream |

Nobody publishes into a stream another service owns, and nobody consumes through a queue another service owns.

## In this repo

Three parties exist: this application, a simulated cart service ([`simulators/cart.ts`](../../simulators/cart.ts)) and a simulated legacy warehouse ([`simulators/warehouse.ts`](../../simulators/warehouse.ts)).

| Resource | Owner | What this application does |
|---|---|---|
| `POST /orders`, `/orders/:id/cancel`, `/payments/webhook` | this application | serves them: commands arrive here ([`http/`](../../http/orders.ts)) |
| Kafka `order.events`, `stock.events` | this application | publishes its outbox rows there through the relay |
| Kafka `cart.checked_out` | the cart service | consumes it in the group `orders` ([`packages/framework/src/consumers/kafka.ts`](../../packages/framework/src/consumers/kafka.ts)) |
| Kafka `cart.checked_out.dead-letter` | this application | writes messages it cannot process |
| RabbitMQ exchange `warehouse.events` | the warehouse | checks that it exists with a passive declare, never creates it |
| RabbitMQ queue `orders.shipments`, its dead-letter exchange and queue | this application | declares them and binds the queue to the warehouse's exchange ([`packages/framework/src/consumers/rabbit.ts`](../../packages/framework/src/consumers/rabbit.ts)) |

[Brokers](../brokers.md) has the full tables.

The RabbitMQ case shows why the rule matters. A passive declare asks "does this exist?" and fails if it does not. Declaring the warehouse's exchange with a type and flags of our own would be wrong either way: if we got there first, we would create an exchange that is not ours, and the warehouse's later declaration could fail on a mismatch. So starting the consumer before the warehouse is ready fails with `NOT_FOUND`, creates nothing, and `startWhenPossible` tries again.

## Why one owner

- **Contracts have one author.** A topic's schema is its producer's published interface. Two writers means two ideas of the schema.
- **Failure has one place to look.** Messages in a topic came from one process, in one order per key.
- **Ordering and idempotency can be reasoned about.** Per-aggregate ordering in `order.events` holds because one relay publishes, keyed by order id. A second writer would break it.
- **Changes do not need a meeting.** The consumer binds its own queue and group, so it can fall behind, replay or add a consumer without touching the producer.

## Anti-patterns this avoids

- **A shared multi-writer queue or topic.** Several services write, several read. It is an integration database with a broker's name on it: nobody can change a message without the others.
- **An intake endpoint that publishes to a broker its own service then reads back.** HTTP in, publish, consume, write. That is a dual write: the publish and the database write can disagree. Here an HTTP command starts a workflow with an id derived from the `Idempotency-Key` header ([`packages/framework/src/http/createApp.ts`](../../packages/framework/src/http/createApp.ts)), and the workflow does the writes itself.

## Messages and jobs

The rule has a companion: a *job* is work this service owns end to end, so it goes through its own durable workflow store; a *message* crosses a service boundary, so it goes through the owner's channel. See [messages vs jobs](../concepts/messages-vs-jobs.md).

## Planned and not built

- **Durable delivery of this service's commands to another service**, as a workflow request with an idempotency key, retried by the runner, instead of a shared queue. Any request handler can already call another service with the step's idempotency key; no outbound command to a peer service is built.
- **An exception: a receiver-owned asynchronous command API** (an AsyncAPI-style intake the receiver owns). Planned as a documented exception, not built.

## Limits

- Ownership is a convention. Nothing in the code stops a developer from adding a publish to someone else's topic; the guard is review and the rule being written down.
- The producer's contract can still change under a consumer. Consumers validate every payload against a schema and set aside what fails it (`dead`), so a breaking change shows up as dead letters rather than corrupt data.

## In the code

- [`packages/framework/src/consumers/`](../../packages/framework/src/consumers/consume.ts), [`app/roles/cart.ts`](../../app/roles/cart.ts), [`app/roles/warehouse.ts`](../../app/roles/warehouse.ts), [`adapters/rabbit/`](../../adapters/rabbit/index.ts)
- Next: [9. The runtime is an internal detail](9-effect-is-internal.md).
