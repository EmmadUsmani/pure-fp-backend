# 1. Operations return descriptions of work

Business logic in this repo never performs a side effect. It describes the effect it wants as a plain object, and a separate interpreter carries it out. This is the property the other eight principles rely on.

## The idea

A normal handler does its work as it goes:

```ts
const order = await db.orders.find(id)
const charge = await payments.capture(order.authorizationId, order.totalCents)
```

A workflow in this repo yields a description of each step and receives the answer:

```ts
const loaded = yield* call(LoadOrder.make({ orderId }))
const captured = yield* call(CapturePayment.make({ orderId, authorizationId, amountCents, holds }))
```

`LoadOrder.make(...)` builds `{ type: "orders/Load", payload: { orderId } }`. Nothing has run. `call` yields that object to whoever is driving the generator and returns the answer that comes back. The workflow cannot tell whether the answer came from Postgres, an in-memory fake, a stored history or a model checker.

The object is called a [request](../concepts/requests.md). The thing that answers it is an *interpreter*, and the pieces of code that perform each request type are *handlers* (the adapters of [principle 4](4-ports-and-adapters.md)).

## What every operation looks like

Every operation is a workflow: routes, consumers, jobs, schedules and reads included. `GET /orders/:id` runs the workflow `orders.get`, which is one `LoadOrder` request and a `Result`. A cron tick runs `maintenance.cleanupProcessedRequests`, which is one `CleanupProcessedRequests` request. Durability is chosen per workflow ([principle 3](3-workflows-and-history.md)); the idiom is the same.

A request type is declared once, with its payload, the domain error it can fail with and the value it returns:

```ts
export const CapturePayment = defineRequest<
  { orderId: OrderId; authorizationId: string; amountCents: Cents; holds: NonEmptyArray<ReservedHold> },
  PaymentDeclined,
  { chargeId: ChargeId }
>()("payments/Capture")
```

`call` returns an `Outcome<R>`, which is `Result<E | Unavailable, A>`. `Unavailable` means "no answer could be obtained": the runtime retried and gave up, and the effect may or may not have happened. Because every call can end this way, every request must be idempotent ([requests](../concepts/requests.md#why-every-request-is-idempotent)).

## Why it pays

One workflow can be run by several interpreters, because a request is data:

| Interpreter | What answers a request | Where |
|---|---|---|
| The live runtime | the real handler, with retries and a timeout | [`runEphemeral`](../../packages/framework/src/runtime/runEphemeral.ts), [`createWorker`](../../packages/framework/src/runtime/worker.ts) |
| `replay` | the recorded result from a stored history | [`replay`](../../packages/framework/src/core/workflow/replay.pure.ts) |
| `drive` | a plain function, in a test | [`drive`](../../packages/framework/src/core/workflow/drive.pure.ts), [`world.fixtures.ts`](../../src/modules/checkout/world.fixtures.ts) |
| The fault injector | the real handler, wrapped to fail in chosen ways | [`testing/faults`](../../packages/framework/src/testing/faults/index.ts) |
| The model checker | every answer the world could give | [`src/modules/checkout/checkout.tla.ts`](../../src/modules/checkout/checkout.tla.ts) |

That is why the checkout test needs no mocking library: its "world" is a function from a request to an answer. It is also how a model checker can run the shipped `checkout` workflow rather than a hand-written copy of it.

## What the type system adds

The request definition ties the pieces together. `call(CapturePayment.make(...))` is typed to return `Outcome<typeof request>`, so the workflow has to handle `PaymentDeclined` and `Unavailable`, and a handler for `payments/Capture` is checked against the same definition by [`handler`](../../packages/framework/src/runtime/handler.ts). The phantom `[resolvesTo]` field in [`Request`](../../packages/framework/src/core/workflow/request.pure.ts) carries the error and value types and never exists at runtime.

## Limits

- The description is only as pure as the workflow that builds it. Nothing in TypeScript stops a workflow from calling `fetch`; [principle 6](6-enforced-purity.md) is how the repo catches that for pure code.
- Describing effects costs an interpreter layer and some ceremony per request type. See [what functional programming costs](../tradeoffs/fp.md).
- A request is data, so it cannot carry a function or a promise. The one exception is the internal `Compensate` marker, which holds an undo thunk. [`saga`](../../packages/framework/src/core/workflow/saga.pure.ts) consumes it and no interpreter or history ever sees it ([sagas](../concepts/sagas.md)).

## In the code

- [`packages/framework/src/core/workflow/request.pure.ts`](../../packages/framework/src/core/workflow/request.pure.ts): `Request`, `defineRequest`, `Outcome`, `Unavailable`.
- [`packages/framework/src/core/workflow/workflow.pure.ts`](../../packages/framework/src/core/workflow/workflow.pure.ts): `defineWorkflow`, `call`.
- [`packages/framework/src/runtime/interpret.ts`](../../packages/framework/src/runtime/interpret.ts): carries out one request, with retries, a timeout and a tracing span.
- [`src/modules/orders/workflows.pure.ts`](../../src/modules/orders/workflows.pure.ts): a small workflow to read first (`getOrder`).
- Next: [2. Decisions are plain pure functions](2-pure-decisions.md).
