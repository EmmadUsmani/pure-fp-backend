# A saga is a workflow with compensation

A workflow that spans several systems cannot use one database transaction. If step three fails after steps one and two succeeded, nothing rolls back for free. A **saga** is the answer: each step that has an effect registers an *undo*, and if the workflow later fails, the undos run in reverse order. A saga is a workflow that does this. A workflow that has nothing to undo, such as the daily cleanup job, is a workflow but not a saga.

The checkout is the example: reserve stock, wait for the payment, capture it, mark the order paid. If the capture is declined or the payment never arrives, the stock must be released and any charge reversed.

## How it is written

Two functions in [`packages/framework/src/core/workflow/combinators.pure.ts`](../../packages/framework/src/core/workflow/combinators.pure.ts) register an undo:

- `withCompensation(request, undo)` performs `request`. If it succeeds, it registers `undo(value)`.
- `compensateWith(undo)` registers an undo for a step that was a whole sub-workflow, so there is no single request to reverse. Call it after the step succeeded, or after it may have succeeded.

And [`saga(body)`](../../packages/framework/src/core/workflow/saga.pure.ts) wraps the body that uses them. The checkout is exactly that:

```ts
export const checkout = defineWorkflow(
  { name: "checkout", durability: "durable" },
  (input) => saga(checkoutSteps(input)),
)
```

Inside, `reserveStock` registers the release of each hold as it takes it, and `capture` registers a void of the authorization:

```ts
if (captured.ok || noAnswer) yield* compensateWith(() => voidAuthorization(authorizationId))
```

## What `saga` does

`saga` forwards every request the body yields to the interpreter and feeds back the outcome. It intercepts the `Compensate` markers instead, and keeps their undos on a stack in memory.

- If the body returns `ok`, the stack is discarded.
- If the body returns `err`, `saga` runs the undos, most recently registered first. Each one is re-run until it returns `ok`: on an `err` it sleeps (1 second, doubling, capped at 60 seconds) and tries again. When the stack is empty, the body's original `err` is returned.

An undo runs through the interpreter like any other step, so it is recorded in the history, retried, and visible to the model checker. The stack itself is never stored. On replay the body runs again and registers the same undos in the same order, so the stack rebuilds itself. This is why an undo is a **thunk** (a function returning a sub-workflow), not a stored request: it is rebuilt from code, not read from a table.

A crash is not a failure. If a worker dies mid-saga, the instance resumes by replay and carries on; compensation runs only when the body itself returns `err`.

## The rules for undos

- **Idempotent.** An undo may run more than once: a retry, or a replay, can repeat it. Releasing a hold that was never taken, or already released, succeeds. Voiding an authorization with no charge succeeds.
- **Deterministic.** An undo runs inside the workflow and is replayed with it.
- **Registered when the effect might have happened.** `reserveStock` registers the release even when the reservation came back `Unavailable` or hit too much contention, because the write may have been applied before the answer was lost. Registering an undo for something that never happened is safe; missing one is not.
- **Eventually succeeding.** Compensation retries forever by design. The models rely on that as a fairness assumption: an undo eventually succeeds. A permanently failing undo parks the saga in retry, which is the right place for a human or an alert.

## What the model found

The checkout model ([models](../models.md#what-it-found)) found a hole in an earlier version: a capture answered `Unavailable` was treated as a plain failure, so the order was cancelled without compensation, but the provider had charged before the answer was lost. The fix added `VoidAuthorization`, which refunds any charge on an authorization and voids it, and registers it for a capture that succeeded *or* got no answer. The checkout model's `noLeakedHolds` and `cancelledMeansRefunded` invariants hold only because compensation retries until it succeeds.

## What a saga does not give you

A saga is **atomic in outcome but not isolated.** While it runs, other work sees its intermediate states: stock is held but not committed, the order is `reserved` but not `paid`. A database transaction hides these; a saga cannot. Real systems handle it in the domain:

- **Pending states.** The order has `pending` and `reserved` before `paid`, and stock has holds that are separate from on-hand units.
- **Semantic locks.** A hold marks units as taken without removing them, so a second checkout cannot take the same units.
- **Commutative, idempotent updates** where possible.

The stock-race model checks the first two: two checkouts racing for the last unit never oversell ([models](../models.md#stock-race-srcmodulesinventorystockracetlats)). Anything beyond that, such as a read that must not see a half-finished order, is domain code, not a framework feature.

## Not a database-style rollback

An undo is a new forward action, not a reversal of the old one. A refund is not "the charge never happened": the customer's statement shows both. Compensation also cannot undo what has left the system (an email already sent). Order steps so the hardest-to-reverse one comes last: the checkout commits holds only after the order is marked paid, and treats a hold that cannot be committed then as non-fatal, because the charge stands.

## In the code

- [`packages/framework/src/core/workflow/saga.pure.ts`](../../packages/framework/src/core/workflow/saga.pure.ts), [`combinators.pure.ts`](../../packages/framework/src/core/workflow/combinators.pure.ts), [`framework.pure.ts`](../../packages/framework/src/core/workflow/framework.pure.ts) (`Compensate`)
- [`src/modules/checkout/workflows.pure.ts`](../../src/modules/checkout/workflows.pure.ts), [`src/modules/inventory/workflows.pure.ts`](../../src/modules/inventory/workflows.pure.ts) (`reserveStock`)
- Tests: [`packages/framework/src/core/workflow/saga.test.ts`](../../packages/framework/src/core/workflow/saga.test.ts), [`src/modules/checkout/checkout.test.ts`](../../src/modules/checkout/checkout.test.ts)
- History and prior art: [a short history of the saga pattern](../tradeoffs/saga-history.md); a similar-looking library with a different idea: [Redux Saga](../tradeoffs/redux-saga.md).
