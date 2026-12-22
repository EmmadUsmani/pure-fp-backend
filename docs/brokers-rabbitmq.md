# RabbitMQ: consuming the warehouse's shipments

A legacy warehouse system dispatches shipments and announces each one on a RabbitMQ exchange. This service listens and marks the matching order `shipped`. The warehouse is the producer; we are one of its consumers.

```
 warehouse.events  (topic, owned by the warehouse)
        │  shipment.dispatched
        ▼
 <queue>   (quorum, durable, ours) ──reject, no requeue──▶ <queue>.dlx (fanout, ours) ──▶ <queue>.dead (ours)
        │
        ▼
 rabbitConsumer ─▶ handleMessage ─▶ orders.markShipped
```

## Who owns what

The rule (README, principle 8) is that nobody writes into another service's broker resources.

| Resource | Owner | What this service does with it |
| --- | --- | --- |
| Exchange `warehouse.events` and the messages published to it | the warehouse | Only checks it exists. |
| Our queue, the one bound to that exchange | us | Declares it (durable, quorum) and binds it. |
| Our dead-letter exchange `<queue>.dlx` and queue `<queue>.dead` | us | Declares them. |

The producer's exchange is declared passively. A passive declare asks the broker "does this exist?" and fails if it does not. It never creates the exchange and never compares our idea of its settings with the real ones. Declaring it with a type and flags of our own would have two bad outcomes: if we got there first we would create an exchange that is not ours, and the warehouse's own later declaration could then fail with a conflict. So starting the consumer before the warehouse has declared its exchange fails with `NOT_FOUND`, and nothing is created.

Binding our queue is an ordinary consumer's right: it adds a route to our queue and changes nothing the warehouse sees. The queue and the binding are durable, so they outlive the process. Messages published while no consumer is running wait in our queue.

## The message

`warehouse.events`, routing key `shipment.dispatched`, a JSON body:

```json
{ "orderId": "order-1", "shipmentId": "shipment-1", "dispatchedAt": "2026-01-01T00:00:00.000Z" }
```

Unknown fields are ignored. `orderId` and `shipmentId` must be non-empty strings; the same constructors that guard the rest of the domain decide what a valid id is. The AMQP `messageId` property identifies the message.

## Delivery semantics

Delivery is at least once. A message can arrive again after a requeue, a consumer restart or a producer re-publish, so the effect must happen once however many times it arrives. Two things provide that:

- The consumer hands `handleMessage` the message id, and the workflow runs under the key `msg:<messageId>`. A message that was already handled is not run again.
- `orders.markShipped` is idempotent by itself: marking an already shipped order with the same shipment is a no-op.

**Message id.** It is the AMQP `messageId`. If a message has none, the id is a SHA-256 of the body. That makes two different messages with byte-identical bodies the same message, so the second would be skipped as a duplicate. A producer that can send the same body twice on purpose must set `messageId`.

**Outcomes.** `handleMessage` decides what happened to a message; the consumer turns that into an AMQP action.

| Outcome | Meaning | AMQP action |
| --- | --- | --- |
| `done` | Handled, including a domain error such as shipping an order that is not paid (logged, not retried). | `basic.ack` |
| `retry` | Could not get an answer (a store or service was unavailable). Might succeed later. | `basic.reject`, requeue, until the attempts are used up; then dead-letter |
| `dead` | Can never succeed (the payload fails validation). | `basic.reject`, no requeue: dead-lettered |

A body that is not JSON is dead-lettered without calling `handleMessage`.

**Attempts.** Our queue is a quorum queue, which counts redeliveries for us: each time a message is requeued by `basic.reject` the broker increments its `x-delivery-count` header. The consumer reads that header, so the attempt number survives restarts and is shared by every instance consuming the queue. We use it instead of a counter of our own because an in-memory counter would reset on restart and a republish-with-a-counter scheme can lose or duplicate the message between the publish and the ack. `maxAttempts` (default 5) is the number of deliveries a message gets; the last failed one is dead-lettered instead of requeued. `basic.nack` with requeue does not increment the count, which is why the consumer uses `basic.reject`.

RabbitMQ 4 also applies its own delivery limit to quorum queues (20 by default). It is a backstop above `maxAttempts`: a message over the limit is dead-lettered as well.

Requeued messages return to the queue immediately; there is no delay between attempts beyond the retries the runtime already makes inside one attempt (`RetryPolicies`).

**Prefetch.** Up to 10 unacknowledged messages are in flight per consumer, handled concurrently.

**Stopping.** `stop()` cancels the consumer, waits for the messages being handled to finish and be acknowledged, then closes the connection. Messages that were prefetched but not started go back to the queue. A process that dies without stopping leaves its unacknowledged messages to be redelivered.

## Dead letters

A dead-lettered message goes to `<queue>.dlx`, a fanout exchange, and from there to `<queue>.dead`, a durable queue with no consumer. The broker adds an `x-death` header (and `x-first-death-reason`) saying which queue it came from and why. Messages stay there until someone looks: inspect them, fix the cause, and either publish them to the producer's exchange again or drop them. Use `deadLetterExchange` to choose another name for the exchange; it must be one we own.

## Wiring

```ts
const consumer = rabbitConsumer({
  url: process.env.RABBITMQ_URL,
  exchange: warehouseExchange, // "warehouse.events": the producer's
  queue: "orders.shipments", // ours
  routingKey: shipmentDispatchedKey, // "shipment.dispatched"
  schema: shipmentDispatchedSchema,
  workflow: markShipped,
  toInput: markShippedInput,
  runtime: { handlers },
  handleMessage,
})
await consumer.start() // rejects if the exchange does not exist yet
// ...
await consumer.stop()
```

## Running the simulator

`simulators/warehouse.ts` plays the warehouse. It declares `warehouse.events` and publishes one `ShipmentDispatched` per order id given on the command line. The message id is `dispatch-<orderId>` and the shipment id `shipment-<orderId>`, so running it twice for the same order sends the same message twice.

```sh
docker compose up -d rabbitmq
RABBITMQ_URL=amqp://pfb:pfb@localhost:55672 node simulators/warehouse.ts <orderId> [<orderId>...]
```

It warns when a message is published while no queue is bound to the exchange, because RabbitMQ would otherwise drop it silently. Start the consumer first (or at least once, so our queue and its binding exist), then run the simulator for the ids of orders that are paid.

## Tests

```sh
RABBITMQ_URL=amqp://pfb:pfb@localhost:55672 DATABASE_URL=postgres://pfb:pfb@127.0.0.1:55432/pfb pnpm test:brokers
```

The broker tests give every exchange and queue they create a name prefixed with a per-run id and delete them afterwards. They cover a dispatch shipping a paid order, the same message twice, a domain error, malformed messages, a handler that fails twice and then succeeds, a handler that never succeeds, restarting the consumer, and starting before the producer's exchange exists.
