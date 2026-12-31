# Model checking

A model is a `*.tla.ts` file written with [TLA-ts](https://www.tla-ts.com). It imports the real code (`decide` and `evolve`, or a whole workflow) and explores every order of events from a small, fixed set of inputs, so the checks run against the shipped code rather than a hand-written copy of it. Each model sits next to the code it checks: the app's four in their modules under `src/modules/`, the framework's two protocol models under `packages/framework/src/`. `pnpm tla` checks every `*.tla.ts` file in both places and CI runs it after `pnpm test`.

## Orders (`src/modules/orders/orders.tla.ts`)

State is one `Order | undefined`, plus two bookkeeping flags. Each exported function that changes state is an action: `place`, `reserve`, `pay`, `ship` and `cancel`. An action builds a real `Command` from literal pools (two order ids, five line sets including a zero quantity, a duplicate SKU and an empty one, two or three hold sets, two charge ids, two shipment ids and all four cancel reasons), runs `decide`, and folds `evolve` over the events. A rejected command is not a step.

Invariants, true in every reachable state:

- `paidOrShippedHasCharge`: paid and shipped orders carry a charge, and shipped ones a shipment.
- `totalMatchesLines`: the total equals the sum of quantity times unit price, over non-empty lines.
- `reservedHasHolds`: reserved, paid and shipped orders hold at least one hold.
- `cancelledKeepsHolds`: a cancelled order has no holds exactly when it was cancelled from pending.
- `paidOnlyAfterReserved`: a paid or shipped order was reserved at some point.
- `acceptedCommandIsIdempotent`: re-issuing an accepted command immediately emits no events.

Action properties, checked on every step:

- `terminalStatusIsFinal`: a cancelled or shipped order never changes status.
- `statusOnlyMovesForward`: status moves only pending, reserved, paid, shipped, or from pending or reserved to cancelled.

## Checkout (`src/modules/checkout/checkout.tla.ts`)

This model drives the real `checkout` saga through the real pure `replay`, against a small fake world, and explores every way the world can answer.

State: the checkout's `history` (the `{ path, request, result }` entries the runtime would store), what `replay` says comes next, and the world: one pending order with its version, the stock of one SKU (one unit) with its version, the payment provider's `charges` (deduplicated by idempotency key), its `refunds`, whether the authorization is still usable, and a fault counter. A step's key is `stepKey(workflowId, path)`, with `path` the history length for a top-level step and `${path}.${i}` for item `i` of an `All`, as the runtime derives it.

Actions:

- `respond(outcome)` answers the request the workflow is waiting on and records it. Storage loads and saves answer from the world with real version checks, and a save can also lose a race (`conflict`) or be applied and then get no answer (`unavailableApplied`). `AwaitAny` answers with a valid authorization, an invalid payload, a customer cancel or a timeout. `Now` and `SleepUntil` answer at once. A capture answers `ok`, `declined`, `Unavailable` with the charge applied, or `Unavailable` without it. A void answers `ok` or `Unavailable`. An `All` answers every item the same way; the order has one line, so it has one item.
- `crashBeforeRecord()` applies the effect of the pending request but does not record it, so the same step runs again on resume with the same key.

Invariants:

- `atMostOneCharge`: the provider never charges twice.
- `noLeakedHolds`: a finished checkout holds no stock.
- `paidMeansCharged`: a paid order has exactly one charge net of refunds, and its hold is committed.
- `cancelledMeansRefunded`: a cancelled order has no charge net of refunds.
- `replayIsDeterministic`: `replay` never reports `nonDeterminism` or `historyTooLong`.

`checkoutFinishes` is a liveness property: the workflow eventually finishes, with `respond` fair.

### What it found

A capture answered `Unavailable` means "no answer", and the provider may have charged before the answer was lost. The checkout used to treat it as a plain failure: it cancelled the order and returned, and no compensation was registered for a capture that did not return `ok`. The model reached that state with `respond("unavailableApplied")` at the capture: the order ended cancelled with one charge and no refund, which violates `cancelledMeansRefunded`.

The fix adds the `VoidAuthorization` request, which refunds any charge made against an authorization and voids it, and is idempotent. When a capture gets no answer, the checkout retries the void until the provider answers, then cancels the order. The void is also the compensation of the capture step, registered when the capture succeeds or gets no answer, so a later failure undoes the charge too. It replaces the per-charge `RefundPayment` in the checkout: one authorization has one capture, so voiding it covers a charge that is known and one that is only suspected.

### Bounds

- One order, one line, one SKU with one unit, so the state space stays small. A second line would make an `All` answer its items independently; the model answers them together.
- At most one fault per run, shared between crashes and blips (a lost save race, a save applied without an answer, a void with no answer). A capture with no answer does not count, because the checkout asks for a capture once. This gives 609 distinct states and takes about 35 seconds. Allowing both a crash and a blip in the same run takes several times longer, because every replay is interpreted.
- A load with no answer is not modelled: it changes nothing, so the retry is the same load.

### Keep the liveness property

`checkoutFinishes` and `@fair` also keep the check on one thread. tla-ts 0.0.24 spreads the expansion of states over worker threads for programs this size, and when it moves the states of this model between them it can stop with `A state refers to an object of another kind than it holds there`. Checking a temporal property with fairness runs on one thread, which avoids it. If a later tla-ts version lifts the limitation, the property is still worth keeping.

## Running

```sh
pnpm tla
```

It exits 0 when every model passes. A violated invariant exits 12 and a violated action property exits 13. Add `-noGenerateSpecTE` (already in the script) to avoid writing trace files.

## Reading a counterexample

The output names the violated invariant or property, then lists the shortest sequence of steps that reaches it. Each `State n` line shows the action and its arguments, for example `pay("c1")`, followed by the value of every variable after that step. The last state is where the rule broke. Line numbers refer to the generated TLA+ module, not to the TypeScript source, so read the action names and arguments instead.

## Bounds

The model only explores the values in its pools, so a bug that needs a different value is not found. To widen the search, add a literal to a pool type in `src/modules/orders/orders.tla.ts`; each addition multiplies the state count. The checkout model's bounds are described in its own section.

## Stock race (`src/modules/inventory/stockRace.tla.ts`)

Two checkouts race for the last unit of one SKU. Each runs the real `reserveStock` inside the real `saga`, driven through the real `replay` with its own history, against one shared fake store holding a `StockItem` and a version. `inventory/Load` returns the item and its version; `inventory/Save` succeeds only while `expectedVersion` is still the stored version, otherwise it answers `VersionConflict`. `stepA()` and `stepB()` answer each instance's next request, so every interleaving of loads and saves is explored (14 distinct states, under a second).

Invariants: `neverOversold` and `atMostOneHoldWins` (never more than the one unit held), `outcomeMatchesHolds` (an instance that reported success holds the unit; one that failed holds nothing), `loserFailsCleanly` (exactly one reserved, the other got `InsufficientStock`) and `replayIsDeterministic`; `bothFinish` is the liveness property, with both steps fair. As a check on the model itself, a store that ignores `expectedVersion` (last write wins) makes both instances report success while only one hold survives, which violates `outcomeMatchesHolds`.

## Relay (`packages/framework/src/outbox/relay.tla.ts`)

The outbox relay and one consumer, as a protocol. Unlike the models above it does not import the code under test: it mirrors the steps of `runOnce`, which claims a batch of unsent rows, publishes them in order and marks the published ones sent in one transaction, and the consumer's dedup on the event id.

State: the rows in the outbox and which are sent, the open transaction's claimed batch and how many of its rows are published, the bus log, the consumer's read position and its applied ids. Four events are written one at a time (`a1`, `a2`, `b1`, `a3`, so two aggregates), and the batch size is two.

Actions:

- `insert()` writes the next event to the outbox.
- `claim()`, `publish()` and `commit()` are the steps of `runOnce`: claim the oldest unsent rows, publish the next claimed row, mark the published rows sent.
- `rejectPublish()` makes the bus reject the next publish: the batch stops there, and the commit marks only the rows before it.
- `crash()` kills the relay with its transaction open: the rows stay unsent, and what it published stays on the bus.
- `consume()` reads the next event on the bus and applies it unless that id was applied before.

Invariants:

- `neverAppliedTwice`: the consumer applies each id at most once, although a crash makes the bus repeat events.
- `sentWasPublished`: a row is marked sent only after the bus accepted it, so a commit never loses an event.
- `publishedInOrderPerAggregate` and `appliedInOrderPerAggregate`: an event reaches the bus, and is applied, only after the earlier events of its aggregate.

`neverLost` is a liveness property: every event is eventually applied, with `insert`, `claim`, `publish`, `commit` and `consume` fair, and crashes and rejections limited to two per run. The model has 4,104 distinct states and checks in about a second.

As a check on the model itself, a consumer that skips the dedup applies an event twice (`insert`, `claim`, `publish`, `crash`, `claim`, `publish`, `consume`, `consume`) and violates `neverAppliedTwice`, which is why publishing is at-least-once and the event id is the consumer's key.

### Bounds

- One relay at a time. Concurrent relays never hold the same row (`FOR UPDATE SKIP LOCKED`), but their batches interleave, so ordering across relays is not checked and is not promised: run one relay per outbox when the order of an aggregate's events matters.
- Order assumes the outbox rows of one aggregate are written in the order of their events, which the writer's optimistic concurrency provides.
- The bus is a single log with one consumer; a consumer that crashes between applying and recording an event is not modelled.

## Worker leases (`packages/framework/src/runtime/worker.tla.ts`)

The durable worker protocol, as an abstract model: it does not import the worker, it mirrors the steps `runOnce` and `advance` take against the workflow store. One workflow instance with three steps, two workers (`W1`, `W2`), leases that run out, process crashes, and an external system that records each step's effect.

State:

- The store: the history (the step each entry records), the status (`running` or `completed`) and the lease (its owner and the ticks it has left; 0 means it has run out).
- Each worker's local view: its mode (`off`, `run` while it advances the instance, `stop` once the advance ended), the history length it has cached for sticky execution, and whether the effect of its current step ran but is not yet recorded.
- The external system: for each step, how many times its effect was attempted and how many times it took effect. It deduplicates by the step's idempotency key, as provider keys and `processed_requests` do, so a re-run of a step is a no-op there.
- Budgets: ticks that run out a lease under a worker that is still advancing, and crashes.

Time is the lease's remaining ticks rather than a clock value, which keeps the state space finite. A claim, a renewal and an expiry read it the way they read `lease_until <= now`.

Actions (each takes a worker, except `tick`):

- `claim` succeeds only when the instance is running and its lease is free or has run out. The worker owns the lease and caches the history's current length.
- `performStep` runs the effect of the step the worker stands at. It does not look at the lease again, so a worker whose lease ran out or was taken over can still run it.
- `appendResult` records the result with a compare-and-set: the store appends only if the history still has the length the worker cached. Otherwise the worker drops its cache and its advance ends.
- `complete` marks the instance completed once all three steps are recorded.
- `renew` extends the lease if the store still names this worker as the owner, as `renew` does (it checks the owner, not the expiry); otherwise the worker learns it lost the lease and stops.
- `release` gives the lease back after a stop or a completion; the store clears it only if the worker still owns it.
- `crash` drops everything the worker held in memory and keeps the store, at most twice per run.
- `tick` lets a tick pass. While a live worker owns the lease, a tick spends a small budget (three), so a lease can run out under a worker that is still advancing. When no live worker owns it, time passes freely, so a crashed worker's lease always runs out.

Invariants:

- `historyHasNoGapsOrDuplicates`: the history is step 0, 1, 2 in order, each once, whoever appended.
- `effectsAppliedOnce`: in the external system, each step's effect took effect at most once. The raw attempt count can exceed one: a crash after the effect but before the append, or a second worker that claimed an expired lease, runs the step again, and only the key's deduplication keeps it to one effect.
- `recordedMeansApplied`: a step in the history has its effect applied, because the effect runs before the record.
- `completedMeansAllSteps`: a completed instance has all three steps recorded and applied exactly once.

`instanceCompletes` is a liveness property: the instance eventually completes, with `claim`, `performStep`, `appendResult`, `complete`, `release` and `tick` fair, and crashes and slow ticks bounded. Removing the fairness of `appendResult` makes it fail, so the property is not vacuous.

The model has 30,105 distinct states and checks in about 30 seconds.

### Why the lease alone does not keep the history right

There is no invariant that only the lease holder appends, because it does not hold. A worker advances without looking at its lease between steps, and the renewal timer only learns about a lost lease when it fires. A worker whose lease ran out in the middle of a step can still append. Adding a counter for appends made without a live lease, as a check on the model, finds one in five steps: `claim("W1")`, `performStep("W1")`, two `tick`s (the lease has 0 ticks left), `appendResult("W1")`, even though nobody took the lease over.

The lease keeps workers off each other's instances most of the time. It is the compare-and-set on the history length that makes a late or concurrent append safe.

### What the negative controls showed

Each control changes the model, runs it and is then reverted.

- No compare-and-set on `appendResult` (the append always succeeds) violates `historyHasNoGapsOrDuplicates` in eight steps: `claim("W1")`, `performStep("W1")`, two `tick`s, `claim("W2")` (the lease ran out), `performStep("W2")`, `appendResult("W1")`, `appendResult("W2")`. Both workers cached length 0, both appended step 0, and the history is `<<0, 0>>`. With the compare-and-set, the second append finds the history at length 1 and the worker stops.
- No deduplication in the external system (every attempt takes effect) violates `effectsAppliedOnce` in six steps: the same sequence up to `performStep("W2")`, after which step 0 has two attempts and two effects. This is the property that fails: the double effect happens before any append, so only the key's deduplication prevents it.
- Asserting that each step is attempted at most once violates in the same six steps, with two attempts and one effect. This shows the raw attempts do exceed one in the unmodified model, and the deduplicated count does not.
- Asserting that only the lease holder appends fails in five steps, as above.

### Bounds

- One instance, three steps, two workers. A step's effect and its record are separate actions, so a crash between them is explored; a crash during the effect itself is the same as one before it.
- The workflow has no waits, signals or children, so a worker never parks an instance: it runs the three steps and completes. Parking and wake-ups are not modelled.
- Lease expiry is the adversary: at most three ticks run out under a worker that is still advancing, and a lease lasts two ticks, so a lease can run out at most once or twice under a live worker. Larger values were not explored.
- Fairness assumes a worker that is advancing is not paused forever, and that renewals happen when the timer fires; `renew` is deliberately not fair, so a worker that never renews is covered.

### The planted bug: the model checks the real provider adapter

The checkout model's provider does not deduplicate by a key the model made up. A `payments/Capture` effect builds the provider call with the real `captureCall` from `src/modules/payments/provider.ts`, passing `{ idempotencyKey: stepKey(...) }` as the runtime would, and the provider remembers charges by the key in that call; a call without a key is never deduplicated. If `captureCall` stops forwarding the key, `crashBeforeRecord` followed by `respond("ok")` charges twice and `atMostOneCharge` fails in nine actions (75 distinct states, about seven seconds). The state count with the key forwarded is unchanged at 609. `docs/planted-bug.md` has the counterexample, the regression fixture made from it and how to reproduce it.
