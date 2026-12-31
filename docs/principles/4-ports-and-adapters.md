# 4. Ports and adapters

A workflow talks to the world through request types. Something else carries each request out. In the usual hexagonal vocabulary, the request definition is the **port** and the code that performs it is the **adapter**. This repo has three kinds of adapter for the same ports, so one workflow runs against all of them.

## The shape

A port is declared in a `.pure.ts` file, with no implementation:

```ts
export const LoadOrder = defineRequest<{ orderId: OrderId }, never, { order: Order | undefined; version: number }>()("orders/Load")
export const SaveOrder = defineRequest<{ order: Order; expectedVersion: number; events: readonly OrderEvent[] }, VersionConflict, { version: number }>()("orders/Save")
```

An adapter is a set of [`Handlers`](../../packages/framework/src/runtime/handler.ts), keyed by request type. A handler is a plain async function:

```ts
type Handler<Payload, E, A> = (payload: Payload, context: HandlerContext) => Promise<Result<E, A>>
```

A domain failure is an `err` result. A rejection means "no answer": the runtime retries it, then reports `Unavailable` to the workflow. The `HandlerContext` carries the step's `idempotencyKey`, which the handler forwards to any external system, and an `AbortSignal` for the timeout. [`handler(definition, run)`](../../packages/framework/src/runtime/handler.ts) checks the function against the definition, and [`combineHandlers`](../../packages/framework/src/runtime/handler.ts) merges sets.

Adapters are plain `Promise`-returning functions on purpose: every library on npm is, and the interpreter wraps them in one place ([9. The runtime is an internal detail](9-effect-is-internal.md)).

Some ports are interfaces rather than requests, because the runtime itself needs them: [`WorkflowStore`](../../packages/framework/src/runtime/workflowStore.ts) (histories, signals, leases), [`EventBus`](../../packages/framework/src/event-bus/eventBus.ts) (what the relay publishes to) and [`Database`](../../packages/framework/src/db/database.ts) (the transaction an adapter works in).

## Three adapters per port

| Kind | What it is | Examples |
|---|---|---|
| In-memory | plain objects, fast, no Docker | [`memoryOrderStore`](../../src/modules/orders/memory.ts), [`memoryStockStore`](../../src/modules/inventory/memory.ts), [`memoryPaymentProvider`](../../src/modules/payments/memory.ts), [`memoryWorkflowStore`](../../packages/framework/src/workflow-store/memory/workflowStore.ts) |
| Live | the real system | [`dbOrderStore`](../../src/modules/orders/db.ts), [`dbStockStore`](../../src/modules/inventory/db.ts), [`dbPaymentProvider`](../../src/modules/payments/db.ts), [`dbWorkflowStore`](../../packages/framework/src/workflow-store/db/workflowStore.ts), [`kafkaEventBus`](../../packages/framework/src/event-bus/kafka/eventBus.ts) |
| Fault-injecting | wraps any adapter and makes it fail on purpose | [`faulty`](../../packages/framework/src/testing/faults/handlers.ts), [`faultyWorkflowStore`](../../packages/framework/src/workflow-store/faulty/workflowStore.ts), [`faultyEventBus`](../../packages/framework/src/event-bus/faulty/eventBus.ts) |

`faulty(handlers, { random, rates })` can reject a call before it runs, reject it after its effect stands (applied, no answer), answer a version conflict, or let time pass first. It is how [seeded simulation](../simulation.md) finds bugs that only appear when a response is lost.

A backend is one of these sets, chosen at start: [`memoryBackend`](../../src/app/roles/backend.ts) or [`dbBackend`](../../src/app/roles/backend.ts). Nothing above that line changes.

## Rows are not domain values

A Postgres row and a domain `Order` are different types. Each table has a typed mapper in each direction in the adapter (`orderToRow`, `orderFromRow`) ([`mappers/orders.ts`](../../src/modules/orders/db.mapper.ts)). `orderFromRow` returns a `Result`: a row that cannot be a valid order (a paid order without a charge, a stray hold on a pending one) is a `CorruptRow`, never a half-valid object. A fast-check property checks that every order state round-trips through a row and back ([`src/modules/orders/db.mapper.test.ts`](../../src/modules/orders/db.mapper.test.ts)).

The Postgres adapters receive only a transaction handle, `Tx`, and wrap every call in [`dbHandler`](../../packages/framework/src/dedup/dbHandler.ts), which gives each request framework-level dedup ([5. The outbox and the inbox](5-outbox-and-inbox.md)). An adapter cannot open its own connection and so cannot write outside the transaction.

## An in-memory adapter is a claim until it is tested

A fake that behaves differently from the real thing makes every test that uses it a lie. So the stores share a **contract test**: one suite, run against the in-memory adapter and the Postgres one.

- [`orderStoreContract.fixtures.ts`](../../src/modules/orders/orderStoreContract.fixtures.ts) and [`stockStoreContract.fixtures.ts`](../../src/modules/inventory/stockStoreContract.fixtures.ts): the shared suites.
- [`orders/memory.test.ts`](../../src/modules/orders/memory.test.ts) and [`inventory/memory.test.ts`](../../src/modules/inventory/memory.test.ts): run them on the memory adapters.
- [`orders/db.pg.test.ts`](../../src/modules/orders/db.pg.test.ts) and [`inventory/db.pg.test.ts`](../../src/modules/inventory/db.pg.test.ts): run the same suites on Postgres (`pnpm test:pg`).
- [`workflowStoreContract.ts`](../../packages/framework/src/testing/workflowStoreContract.ts) does the same for the workflow store.

The contract covers what workflows rely on: absent state loads as version 0, a stale version is rejected and stores nothing, exactly one of two concurrent saves from the same version wins, and events are recorded in order with the save.

## Limits

- A contract test shows that two adapters agree on the cases it lists, not on every case. Fake semantics are the first place a real system surprises you. The [planted bug](../planted-bug.md) is the example: the provider fakes had to be taught to dedup only by the key in the call, as a real provider does.
- Adding a new kind of request means touching every adapter that has to answer it. That is the expression problem, a trade rather than a flaw ([what FP costs](../tradeoffs/fp.md)).
- A port is only as honest as its error type. `Unavailable` tells the workflow "maybe"; it is the adapter author's job to make the request safe to repeat.

## In the code

- A feature is one folder under `src/modules/`. Its ports are in [`requests.pure.ts`](../../src/modules/orders/requests.pure.ts), its adapters in [`memory.ts`](../../src/modules/orders/memory.ts) and [`db.ts`](../../src/modules/orders/db.ts) beside it.
- Each module names its adapters per driver in its `module.ts` ([Modules](../concepts/modules.md)), and [`src/app/roles/backend.ts`](../../src/app/roles/backend.ts) wires the modules to one driver.
- Next: [5. The outbox and the inbox](5-outbox-and-inbox.md).
