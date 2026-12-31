# Messages vs jobs

Two words get used for "work that happens later", and they mean different things here. The difference decides which tool carries the work and who owns the contract.

- A **job** is work this service owns from start to finish. It is enqueued in this service's own database, in the same transaction as whatever caused it, and run by this service's workers.
- A **message** is a command or an event that **crosses a service boundary**. It travels on a channel owned by one of the two services, and the receiver has no say in when it arrives or how many times.

## Jobs are workflows

There is no separate job queue. A job is a durable workflow plus its input, stored as a row in the workflow store, and a worker with a lease runs it ([`createWorker`](../../packages/framework/src/runtime/worker.ts)). The workflow store is the queue. This gives jobs what workflows have: a history, retries, timers, crash recovery.

How each kind of job maps:

| Job | How it is expressed | Where |
|---|---|---|
| Start background work from a request | create the instance with an id derived from the request's idempotency key; starting it twice is a no-op | `checkout/Start` creates `checkout:<orderId>` ([`src/modules/checkout/runtime.ts`](../../src/modules/checkout/runtime.ts)) |
| Run something later | the workflow yields `SleepUntil`; the worker parks it until then | [`sleepUntil`](../../packages/framework/src/core/workflow/combinators.pure.ts) |
| Wait for something to happen | the workflow yields `AwaitAny` on named signals, with an optional deadline; a webhook or event delivers the signal | the checkout's `payment.authorized` / `order.cancelled` |
| Run on a schedule | the scheduler creates one instance per cron tick, with the id `name:<tick time>` | [`createScheduler`](../../packages/framework/src/runtime/scheduler.ts), [`src/modules/maintenance/schedule.ts`](../../src/modules/maintenance/schedule.ts) |
| Fan out | `startChild` creates a child instance with its own history; `awaitChild` waits for it | [`child.pure.ts`](../../packages/framework/src/core/workflow/child.pure.ts) |

The cron id is why a tick runs once: instance creation is idempotent by id, so any number of schedulers can try the same tick and only one instance exists. The tick time is the logical date, passed as the workflow's input. A catch-up run after downtime for Monday's tick still processes Monday, however late it runs, because the workflow reads the date from its input and not from the clock.

Idempotency across the board: the id is the key. An HTTP client sends `Idempotency-Key`, and the route's workflow id is `<method> <path> <key>` ([`createApp.ts`](../../packages/framework/src/http/createApp.ts)), so a retried request replays the same step keys.

## Messages are owned by someone

A message means a channel, and a channel has an owner ([8. Every channel has one owner](../principles/8-channel-ownership.md)):

| Message | Owner of the channel | Receiver does |
|---|---|---|
| `cart.checked_out` (Kafka) | the cart service | consumes it and runs `orders.place` |
| `ShipmentDispatched` on `warehouse.events` (RabbitMQ) | the warehouse | binds its own queue and runs `orders.markShipped` |
| `order.events`, `stock.events` (Kafka) | this service | publishes outbox rows; others consume |
| `POST /orders`, `/payments/webhook` (HTTP) | this service | serves the command |

A message is not a job, but a consumer usually turns one into a workflow run. [`handleMessage`](../../packages/framework/src/consumers/consume.ts) runs the consumer's workflow with the id `msg:<message id>`, so a redelivered message replays the same step keys and repeats no effect (the inbox, [5. The outbox and the inbox](../principles/5-outbox-and-inbox.md)). The consumer's workflow is ephemeral; it starts the durable checkout as a request, which creates a job.

## How the two meet

An order placed from the cart message runs through both:

1. A message arrives on Kafka. `handleMessage` runs `orders.place` as the workflow `msg:<id>`.
2. `orders.place` saves the order (an app-database write that also writes the `OrderPlaced` outbox row) and yields `checkout/Start`.
3. `checkout/Start` creates the job `checkout:<orderId>` in the workflow store. A worker picks it up.
4. The checkout parks waiting for payment. The payment provider's webhook arrives over HTTP, runs `payments.authorized` and signals `payment.authorized` to the job.
5. The checkout finishes. Its `OrderPaid` event leaves through the outbox. Later the warehouse announces the dispatch on its own exchange, a message in the other direction, and `orders.markShipped` records it.

## Who retries

A message is delivered at least once, and the broker may redeliver it. The consumer answers `done`, `retry` or `dead` for each delivery ([brokers](../brokers.md#commit-and-dead-letter-rules)), and the attempt count bounds the retries. Inside one delivery, the interpreter retries a step that gets no answer, three attempts by default. A job has no broker: the interpreter retries a step the same way, and a worker whose lease expires is replaced by another, which resumes from the history. Either way, a step may run more than once, so every step is idempotent.

## Planned and not built

- Durable delivery of this service's commands to other services as a retried workflow request, as an alternative to a shared queue. See [principle 8](../principles/8-channel-ownership.md#planned-and-not-built).
- A WebSocket message as an entry point (Phase 10).

## Limits

- Jobs inherit Postgres throughput. The workflow store is a database table claimed with `FOR UPDATE SKIP LOCKED`, which is fine for business processes and a poor fit for very high-volume fire-and-forget work.
- A consumer run as an ephemeral workflow has no stored history. If the process dies mid-run, the broker redelivers and the step keys make the repeat safe, but there is nothing to replay.
