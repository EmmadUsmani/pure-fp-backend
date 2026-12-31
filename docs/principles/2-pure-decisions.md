# 2. Decisions are plain pure functions

The rules of the business live in two functions per aggregate, and neither performs I/O:

```ts
decide(state, command) -> Result<Error, events>
evolve(state, event)   -> state
```

`decide` answers "is this command allowed, and what happened because of it?". `evolve` applies one event to a state. Together they are the whole state machine of an order or a stock item. They are ordinary TypeScript functions, with no generators, requests or runtime library.

## An order, concretely

[`src/modules/orders/decide.pure.ts`](../../src/modules/orders/decide.pure.ts) takes an `Order | undefined` and a `Command` (`PlaceOrder`, `MarkReserved`, `MarkPaid`, `MarkShipped`, `CancelOrder`) and returns the events or an `OrderError`:

```ts
case "reserved":
  return sameItems(order.holdIds, command.holdIds) ? alreadyDone : conflicting(command)
```

[`evolve`](../../src/modules/orders/evolve.pure.ts) folds one event into the state. A state is a discriminated union ([`types.ts`](../../src/modules/orders/types.pure.ts)): `pending`, `reserved`, `paid`, `shipped` or `cancelled`, and each variant carries only the fields that exist at that point. A `PaidOrder` has a `chargeId`; a `PendingOrder` does not, so there is no state in which a pending order has a charge. The `switch` over `status` is checked for exhaustiveness by the compiler, so adding a status is a compile error in every place that has to handle it.

## Idempotent by construction

Every command is idempotent: re-issuing one that already took effect returns `ok([])`, no events. `decidePay` on a paid order with the same `chargeId` is `alreadyDone`; with a different one it is a `ConflictingCommand`. This is what lets the runtime retry a request safely ([requests](../concepts/requests.md#why-every-request-is-idempotent)).

## From decision to storage

A decision does nothing until a workflow saves it. [`handleOrderCommand`](../../src/modules/orders/workflows.pure.ts) is that workflow:

1. `LoadOrder` returns the order and its `version`.
2. `decide` it, then `evolve` the events over the loaded state.
3. If there are events, `SaveOrder` with `expectedVersion: version`.
4. On a `VersionConflict`, load again and decide again, up to three attempts, then `TooMuchContention`.

Step 4 is why `decide` has to be pure. Re-deciding on a fresh snapshot is only safe if deciding changes nothing. The store compares versions, so two writers cannot both win: this is optimistic concurrency ([state](../concepts/state.md)). Stock uses the same shape in [`handleStockCommand`](../../src/modules/inventory/workflows.pure.ts).

## What checks it

Because `decide` and `evolve` are functions of their arguments, they are the most heavily checked code in the repo:

- Example tests: [`src/modules/orders/decide.test.ts`](../../src/modules/orders/decide.test.ts).
- Property tests with fast-check over random command sequences, for example that every emitted event changes the state and that re-issuing an accepted command yields no events: [`src/modules/orders/properties.test.ts`](../../src/modules/orders/properties.test.ts).
- The model checker explores every order of commands from a small pool and checks invariants such as "a paid order has a charge": [`src/modules/orders/orders.tla.ts`](../../src/modules/orders/orders.tla.ts), described in [models](../models.md).

All three run the real `decide` and `evolve`; none has a copy.

## Types as part of the rules

The domain is typed tightly. Ids and money are branded ([`src/shared/brand.pure.ts`](../../src/shared/brand.pure.ts)): `Cents` and `Quantity` are non-negative safe integers made only by their constructors, and ids are non-empty strings. Errors are values: [`Result`](../../packages/framework/src/core/result.pure.ts) is `{ ok: true, value } | { ok: false, error }`, and pure code never throws (the one exception, [`assertNever`](../../packages/framework/src/core/assertNever.pure.ts), is unreachable by construction). The signature of `decide` shows every way it can fail.

## Limits

- `decide` sees one snapshot. It cannot know that another writer changed the state a moment later; the version check is what catches that at save time.
- A rule that spans two aggregates (a payment needs a reservation) is not a `decide`. It is a workflow that coordinates them ([3. Workflows and history](3-workflows-and-history.md)), and the cross-aggregate guarantees are checked by the checkout and stock-race models.
- Pure does not mean right. A wrong rule is still wrong; it is just cheap to test.

## In the code

- [`src/modules/orders/`](../../src/modules/orders/index.pure.ts): `decide`, `evolve`, `transitions`, `types`, all `.pure.ts`.
- [`src/modules/inventory/`](../../src/modules/inventory/index.pure.ts): the same for a stock item and its holds.
- Next: [3. Workflows are generators, and their state is their history](3-workflows-and-history.md).
