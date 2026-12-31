# Seeded fault-injection simulation

The fourth rung of the [verification ladder](../README.md): run the whole system, with faults injected, under one seed, and check global invariants after every step. Any failing seed reproduces the same run, step for step.

```sh
pnpm test:sim                # seeds 1..200 (SIM_SEEDS=500 for more), a few seconds
SIM_SEED=123 pnpm test:sim   # one seed, with its whole trace printed
```

Nothing here needs Docker: the simulation runs on the in-memory adapters. It is not part of `pnpm test`.

## What is simulated

One system, HTTP aside: the ephemeral workflows an HTTP request would run (`placeOrder`, `paymentAuthorized`, `cancelOrder`), the durable checkout, two workers that share a workflow store, the outbox relay, an event bus and a consumer. The code is in `src/app/testkit/simulation/`; the fault-injecting wrappers are the framework's `faulty` handlers (`/testing`), `faultyWorkflowStore` (`/workflow-store/faulty`) and `faultyEventBus` (`/event-bus/faulty`).

**Determinism.** A tiny seeded generator (mulberry32) makes every choice. Time is a fake clock that moves only when an actor moves it; the workers, the `Now` request and the lease and deadline arithmetic all read it. Retries have no backoff and no real timeout, and a fault is a rejection, never a hang. Every step is awaited before the next one, so the same seed gives the same trace line for line. The determinism test runs one seed twice and compares the traces.

**Actors.** Each tick the generator picks one:

- A client places an order, 1 or 2 lines over two SKUs with small stock, with a stable client id as its workflow id. Sometimes it retries an earlier id, as an HTTP client does with the same Idempotency-Key. Until a placement is answered, the client keeps retrying it.
- The payment provider delivers `payment.authorized` (one in five carries a `decline…` authorization) or the customer cancels. A webhook is sometimes delivered twice.
- A worker runs once, or both run together. A worker may die partway through a run: that call's effect may or may not have happened, every later call rejects, it releases nothing and stays down for a few ticks, so its leases run out as the clock moves.
- Time passes: a few seconds, a lease or more, minutes, or past the 30-minute payment window.
- The relay publishes a batch and may die between publishing and marking it sent.
- The consumer takes the next delivery, applies it once per event id and may die before applying it or before acknowledging it.

**Faults.** `faulty(handlers, { random, rates })` wraps any `Handlers`. For each call it picks one of: pass through; reject before the effect (nothing changed); reject after the effect (the inner handler ran, the caller sees a rejection: *applied but no answer*); for a versioned save, answer `VersionConflict` without saving; or let time pass first. Rates are set per request type. `faultyWorkflowStore` does the same per store method and `faultyEventBus` for a publish. A request is tried at most twice, so some requests do end `Unavailable`.

**The relay.** `createRelay` needs a database, so the simulation uses a small memory relay in the same directory. It follows the same protocol: claim the first unsent rows in order, publish them in order up to the first rejection, mark the published ones sent. The rows are the events the memory order and stock stores recorded. A death between publishing and marking publishes the batch again.

## Invariants

Checked after every tick, and once more after a settling phase in which faults stop, crashed workers come back, clients retry whatever was never answered and the clock moves past every lease and deadline.

Always true, mid-flight included:

- Stock is never oversold: available stock, on hand minus holds, is at least 0 for each SKU.
- An order is never charged more than once, net of refunds, and a paid order is charged exactly once.
- A hold is committed only for a paid order and never released for one.
- A finished checkout holds no stock.
- No checkout instance fails (non-determinism) and every history replays against the checkout.
- The consumer applies no event id twice.

True once everything has settled:

- Every order is paid or cancelled; a paid order's holds are committed and a cancelled order's are released or never taken.
- An order has one net charge if and only if it is paid.
- Stock on hand is what was stocked minus what paid orders took.
- Every order has a checkout that completed, and its answer is ok exactly when the order is paid.
- Every saved event was published at least once, and the consumer applied each event id exactly once.
- Every client request was eventually answered.
- Liveness: all of that happens within a budget of settling rounds.

A violation throws a `SimulationFailure` with the seed, the tick, the invariant and the last steps of the trace, and the whole trace is on the error.

## Reproducing a seed

```sh
SIM_SEED=1 pnpm test:sim
```

prints the trace of seed 1, whether it passes or fails. A trace reads like this (a worker, with the faults that hit it):

```
t15 both workers run together
  worker-2 advanced 0
  fault rejectBefore inventory/Save (worker-1)
  fault rejectAfter payments/Capture (worker-1)
  fault rejectAfter inventory/Save (worker-1)
  worker-1 advanced 1
```

From code, `runSimulation({ seed, ticks, settleRounds, without })` returns the trace and a summary or throws. `without` switches a kind of trouble off, which narrows a failure down and drives the negative controls below.

## What the negative controls found

A simulation that passes proves little until it is shown to fail. Each control below was run over seeds 1 to 200 and then taken out again; none is committed.

**The planted double charge.** With [the planted bug](planted-bug.md) applied (`captureCall` drops the idempotency key), 136 of 200 seeds fail, the first one seed 1 at tick 15:

```
t15 both workers run together
  worker-2 advanced 0
  fault rejectBefore inventory/Save (worker-1)
  fault rejectAfter payments/Capture (worker-1)
  fault rejectAfter inventory/Save (worker-1)
  worker-1 advanced 1
  VIOLATION an order is never charged more than once: order ca474054-… has 2 net charges: charge-1, charge-2
```

The capture was applied and its answer was lost (`rejectAfter payments/Capture`), so the runtime retried it with the same step key. The fixed adapter forwards the key and the provider answers with the first charge; the planted one sends none and the provider charges again.

**No "applied but no answer" fault.** With every rejection-after-effect rate set to 0, no failing store calls and no workers dying, the planted bug passes all 200 seeds. Nothing in the run ever repeats a step after its effect, so the missing key is never used: this is the same blind spot as the checkout example tests, whose fake world answers every request exactly once. Putting any one of the three back exposes it:

| Faults left on | Seeds failing (of 200) | First |
|---|---|---|
| all of them | 136 | seed 1 |
| rejection after the effect on the adapters only (no store faults, no crashes) | 127 | seed 3 |
| store faults only (no rejection after the effect, no crashes) | 27 | seed 6 |
| workers dying only (no rejection after the effect, no store faults) | 12 | seed 8 |
| store faults and dying workers (no rejection after the effect) | 25 | seed 2 |

The "applied but no answer" case is broader than one fault: it is any failure between a request's effect and its record in the history. A rejected `append` right after a capture, and a worker dying between the two, repeat the capture just as a lost answer does, so they expose the bug too.

**A consumer without its inbox.** Switching the consumer's deduplication off (`without: ["consumerDedup"]`) fails every seed, the first at tick 84 of seed 1, with `the consumer applies each event at most once: applied more than once: order:1`. The relay publishes a batch twice after dying before it marks it, and the consumer is handed an event again after dying before it acknowledges it: only the inbox keeps those repeats from applying twice.

With the real code, all 200 seeds pass.

## Limits

The simulation runs on the memory adapters, so it checks the framework's logic, not Postgres: transactions, locking and `SKIP LOCKED` are the job of `pnpm test:pg` and the [models](models.md). Two relays never run at once. A client that sees an error from `placeOrder` must retry with the same id, because placing the order and starting its checkout are two steps; the simulation's clients do.
