# The planted bug: a double charge

A payment adapter that does not forward the framework's idempotency key to the provider. The checkout example and property tests do not see it. The checkout model finds it in seven seconds, against the real adapter code.

## The bug

The runtime hands every adapter a `HandlerContext.idempotencyKey`, stable across retries and re-runs of a step, "to forward to any external system". `src/modules/payments/provider.ts` turns our requests into provider calls. `captureCall(payload, context)` builds the capture call and puts `context.idempotencyKey` in it. The provider is external, so the only thing that stops it charging twice for the same capture is that key. The planted change builds the call from the payload only:

```diff
 export const captureCall = (
   { authorizationId, amountCents, orderId }: PayloadOf<ReturnType<typeof CapturePayment.make>>,
-  { idempotencyKey }: ProviderCallContext,
-): ProviderCaptureCall => ({ authorizationId, amountCents, orderId, idempotencyKey })
+  // eslint-disable-next-line @typescript-eslint/no-unused-vars
+  _context: ProviderCallContext,
+): ProviderCaptureCall => ({ authorizationId, amountCents, orderId })
```

It type-checks, because `idempotencyKey` is optional in `ProviderCaptureCall`. The lint rule `no-unused-vars` flags the unused parameter, so the patch silences it. A real change would do the same, or build the call in a way that never names the parameter.

The two fake providers (`src/modules/payments/memory.ts`, `src/modules/payments/db.ts`) behave like a real payment API: they deduplicate a capture only by the key in the call. A call without a key always charges. The Postgres provider does not run its capture through `dbHandler`, whose `processed_requests` table is the framework's own dedup and would answer a repeated step before the provider saw it. A real provider is not behind our dedup, so the fake must not be either.

## What did and did not catch it

Measured with the planted patch applied (1022 tests in `pnpm test`, 313 in `pnpm test:pg`, 64 of them skipped without brokers):

| Check | Result |
| --- | --- |
| `pnpm typecheck`, `pnpm lint`, `pnpm check:deps` | pass |
| Checkout example tests (`src/modules/checkout/checkout.test.ts`) | pass |
| Checkout property test (`src/modules/checkout/properties.test.ts`) | pass |
| `src/modules/payments/memory.test.ts`: "captures an authorized payment and records the charge" and "dedups by idempotency key" | **fail**: the first charge has no key, and a repeated capture charges again |
| `src/modules/checkout/doubleCharge.regression.test.ts` | **fail**: two charges |
| Everything else in `pnpm test` | pass: 1019 of 1022 |
| `pnpm test:pg`: `src/modules/payments/db.pg.test.ts` (3 tests: the stored key, dedup across a restart, concurrent duplicates) | **fail** |
| `pnpm test:pg`: `src/modules/checkout/doubleCharge.regression.pg.test.ts` | **fail** |
| `pnpm test:pg`: `src/app/roles/endToEnd.pg.test.ts`, "another worker takes over after the lease runs out, and the payment is captured once" | **fail**: two charge rows |

So tests that hand the provider the same step twice do catch it. Those are the tests of the fake providers, the two regression tests made from the model's counterexample (below), and one end-to-end test that kills a worker between the charge and its record. Someone had to think of that scenario and write it, and it only runs for the crash point the test names.

The checkout example and property tests cannot catch it, and why is concrete. They run the saga against `src/modules/checkout/world.fixtures.ts`, a hand-written world in which `capture()` records a charge for every `payments/Capture` request it is given. That world has no idea of an idempotency key, so it assumes the adapter deduplicates. It also never repeats a step: `drive` answers each request once and never loses an answer, so the saga asks for the capture once, and "at most one charge" holds trivially. The `unavailableCharged` scenario is the closest, a capture that charged but got no answer, and the saga handles that with a void, not by capturing again. Nothing in these tests calls `captureCall`.

The checkout model (`src/modules/checkout/checkout.tla.ts`) differs in two ways. It builds the provider call with the real `captureCall`, and the provider dedups by `call.idempotencyKey`. And it has a `crashBeforeRecord` action, so the step that was applied but not recorded runs again at every point of the run.

## The counterexample

`npx tla src/modules/checkout/checkout.tla.ts -noGenerateSpecTE` fails in about seven seconds, 75 distinct states, depth 10:

```
Error: Invariant atMostOneCharge is violated.
```

The actions, in order (`src/modules/checkout/double-charge.trace.txt` has the whole trace):

```
State 1: <Initial predicate>
State 2: <respond("ok") ...>      orders/Load                       the order, pending
State 3: <respond("ok") ...>      inventory/Load
State 4: <respond("ok") ...>      inventory/Save                    reserve the one unit
State 5: <respond("ok") ...>      orders/Load
State 6: <respond("ok") ...>      orders/Save                       the order is reserved
State 7: <respond("ok") ...>      framework/Now
State 8: <respond("ok") ...>      framework/AwaitAny                payment.authorized
State 9: <crashBeforeRecord ...>  payments/Capture: the provider charges, the history never records it
State 10: <respond("ok") ...>     payments/Capture again, same step
```

State 9, trimmed. The next request is the capture at step 7, and the world holds one charge, made without a key:

```
/\ next = [ tag |-> "next",
  path |-> "7",
  request |->
      [ type |-> "payments/Capture",
        payload |->
            [ orderId |-> "o1",
              authorizationId |-> "auth-1",
              amountCents |-> 500,
              holds |-> << [ quantity |-> 1, orderId |-> "o1", sku |-> "a", holdId |-> "o1:a" ] >> ] ] ]
/\ world = [ ...
  authorized |-> TRUE,
  charges |-> << [ key |-> Undefined, chargeId |-> "charge-1", authorizationId |-> "auth-1" ] >>,
  refunds |-> <<>>,
  blips |-> 0 ]
/\ crashes = 1
```

State 10, the same capture runs again after the resume. The key is `Undefined` again, so the provider has nothing to dedup on:

```
/\ world = [ ...
  charges |->
      << [ key |-> Undefined, chargeId |-> "charge-1", authorizationId |-> "auth-1" ],
         [ key |-> Undefined, chargeId |-> "charge-2", authorizationId |-> "auth-1" ] >>,
  refunds |-> <<>>,
  blips |-> 0 ]
/\ crashes = 1
```

The customer is charged twice for one order. In production this is a worker killed after the provider answered and before the history row was written, or a lost response followed by a retry.

## The regression fixture

`scripts/trace-to-fixture.mjs` (Node built-ins only) reads the TLA-ts output from a file or stdin, takes the `history` variable of the last state, parses TLA-ts values (`<< >>`, `[k |-> v]`, strings, integers, booleans, `Undefined`) and writes the `{ path, request, result }` entries as JSON:

```sh
npx tla src/modules/checkout/checkout.tla.ts -noGenerateSpecTE > trace.txt   # exits 12 while the bug is there
node scripts/trace-to-fixture.mjs double-charge trace.txt      # writes src/modules/checkout/double-charge.history.json
```

`src/modules/checkout/double-charge.trace.txt` is the trace as printed, from the error line to the last state, and `scripts/traceToFixture.test.ts` checks that the script turns it into the checked-in fixture and parses every kind of value.

The fixture is the checkout's history at the crash: eight steps, the last one the capture. Two regression tests replay it:

- `src/modules/checkout/doubleCharge.regression.test.ts` replays the history with the real `replay` (it asks for step 8, so it is a genuine checkout history), then delivers the capture step to the in-memory provider twice with the same step key, as a crash and a re-run would, and asserts one charge and the same answer both times.
- `src/modules/checkout/doubleCharge.regression.pg.test.ts` does the same against the Postgres provider.

Both fail with the planted patch (two charges) and pass with the fix.

## The fix

`captureCall` forwards `context.idempotencyKey`. The fix is the line the patch removes, so the tree as committed has it. Dedup is then the provider's, and the step's key is the same on the crash and on the re-run, so the second call returns the first charge. The model completes with no error (609 distinct states, about 45 seconds) and so do both regression tests.

## Reproduce it

`src/modules/checkout/planted-bug.patch` is the change above. Apply it, look, and take it out again, with no stash:

```sh
git apply src/modules/checkout/planted-bug.patch
npx tla src/modules/checkout/checkout.tla.ts -noGenerateSpecTE          # Error: Invariant atMostOneCharge is violated.
pnpm vitest run src/modules/checkout/doubleCharge.regression.test.ts   # fails: two charges
pnpm test                                                 # fails in the provider and regression tests; the checkout tests pass
DATABASE_URL=... pnpm test:pg                             # fails in the Postgres provider, regression and worker-takeover tests
git apply -R src/modules/checkout/planted-bug.patch
```

To make your own counterexample from a different bug, run the model, save its output and give it to `scripts/trace-to-fixture.mjs`.
