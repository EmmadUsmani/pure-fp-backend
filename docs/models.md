# Model checking

`models/` holds [TLA-ts](https://www.tla-ts.com) models. A model imports the real code from `core/` (`decide` and `evolve`, or a whole workflow) and explores every order of events from a small, fixed set of inputs, so the checks run against the shipped code rather than a hand-written copy of it. `pnpm tla` checks every `models/**/*.tla.ts` file and CI runs it after `pnpm test`.

## Orders (`models/orders.tla.ts`)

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

## Checkout (`models/checkout.tla.ts`)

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

The model only explores the values in its pools, so a bug that needs a different value is not found. To widen the search, add a literal to a pool type in `models/orders.tla.ts`; each addition multiplies the state count. The checkout model's bounds are described in its own section.

## Stock race (`models/stockRace.tla.ts`)

Two checkouts race for the last unit of one SKU. Each runs the real `reserveStock` inside the real `saga`, driven through the real `replay` with its own history, against one shared fake store holding a `StockItem` and a version. `inventory/Load` returns the item and its version; `inventory/Save` succeeds only while `expectedVersion` is still the stored version, otherwise it answers `VersionConflict`. `stepA()` and `stepB()` answer each instance's next request, so every interleaving of loads and saves is explored (14 distinct states, under a second).

Invariants: `neverOversold` and `atMostOneHoldWins` (never more than the one unit held), `outcomeMatchesHolds` (an instance that reported success holds the unit; one that failed holds nothing), `loserFailsCleanly` (exactly one reserved, the other got `InsufficientStock`) and `replayIsDeterministic`; `bothFinish` is the liveness property, with both steps fair. As a check on the model itself, a store that ignores `expectedVersion` (last write wins) makes both instances report success while only one hold survives, which violates `outcomeMatchesHolds`.

## Relay (`models/relay.tla.ts`)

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
