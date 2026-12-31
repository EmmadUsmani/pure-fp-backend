# 7. A ladder of verification

No single technique finds every kind of bug, so the repo stacks five, cheapest first. Each rung catches a class of bug the one below it cannot, and each runs the real code, not a copy.

| Rung | Checks | Run with | Needs |
|---|---|---|---|
| 1. Types | shapes, impossible states, ordering rules that fit in a type | `pnpm typecheck` | nothing |
| 2. Example tests | one scenario at a time, on in-memory adapters | `pnpm test` | nothing |
| 3. Property tests | a rule over many generated inputs | `pnpm test` | nothing |
| 4. Seeded simulation | the whole system under random faults | `pnpm test:sim` | nothing |
| 5. Model checking | every interleaving, crash and answer, up to a bound | `pnpm tla` | nothing |

Postgres and broker tests (`pnpm test:pg`, `pnpm test:brokers`) run beside the ladder, because they check the adapters against real systems rather than the logic.

## 1. Types

Branded ids and money ([`src/shared/brand.pure.ts`](../../src/shared/brand.pure.ts)), discriminated unions for order and stock state, `Result` for errors, and capability tokens. A payment can be captured only with `ReservedHold`s, which only `reserveStock` can mint:

```ts
export type ReservedHold = Brand<StockHold, "ReservedHold">
// CapturePayment's payload requires holds: NonEmptyArray<ReservedHold>
```

So "reserve before capture" is a compile-time rule. Types do not track *how many times* something happens or the order of unrelated steps; that is for the lower rungs ([theoretical limits](../tradeoffs/fp.md#theoretical-limits)).

## 2. Example tests

Given a history, assert on the next request; or drive a workflow against a small hand-written world and assert on the end state. [`src/modules/checkout/checkout.test.ts`](../../src/modules/checkout/checkout.test.ts) runs the checkout with [`drive`](../../packages/framework/src/core/workflow/drive.pure.ts) against [`world.ts`](../../src/modules/checkout/world.fixtures.ts), and scripts each answer: a declined payment, a capture that charged but got no answer, a storage blip. No mocking library, no database. This is the rung that reads like documentation.

## 3. Property tests

fast-check generates inputs and checks a rule over all of them. Examples: every emitted order event changes the state, and re-issuing an accepted command yields no events ([`src/modules/orders/properties.test.ts`](../../src/modules/orders/properties.test.ts)); the checkout always terminates, charges at most once and ends paid or cancelled and clean ([`src/modules/checkout/properties.test.ts`](../../src/modules/checkout/properties.test.ts)); every order state round-trips through a table row ([`src/modules/orders/db.mapper.test.ts`](../../src/modules/orders/db.mapper.test.ts)).

Properties catch cases nobody thought to write, but only within the world the generator builds. A world that answers every request exactly once never repeats a step.

## 4. Seeded simulation

The whole system runs in one process under one seed: clients, workers that die, a relay, a bus and a consumer, with faults injected into the adapters by [`faulty`](../../packages/framework/src/testing/faults/handlers.ts). Global invariants are checked after every step, and a failing seed reproduces the same run line for line. Details, the invariants and the negative controls are in [simulation](../simulation.md).

## 5. Model checking

[TLA-ts](https://www.tla-ts.com) models import the real `decide`, `evolve`, `replay` and the real `checkout` workflow, and explore every order of events from a small fixed set of inputs, including every crash point. See [models](../models.md) for the five models and what each found. A violated invariant prints the shortest sequence of steps that reaches it.

## What each rung misses: one bug through the ladder

[The planted bug](../planted-bug.md) is a payment adapter that forgets to forward the idempotency key. With it planted:

| Rung | Result |
|---|---|
| Types, lint, dependency rules | pass: the key is optional in the provider call type |
| Checkout example and property tests | pass: their world answers each request once and never repeats a step |
| Tests of the fake providers and one worker-takeover test | fail, but only because someone wrote that exact scenario |
| Seeded simulation | fails on most seeds, as soon as a rejection after the effect is allowed |
| Model checking | fails with a nine-step counterexample, found because the model has a `crashBeforeRecord` action and calls the real adapter code |

The ladder works because the rungs fail differently. A bug that survives the upper rungs does so because the world they model is too kind.

## Negative controls

A check that passes proves little until it is shown to fail. The simulation and models were each run with a known bug put back, then reverted: no deduplication in the consumer, no compare-and-set on the history, a provider that charges on every call. The results are listed in [simulation](../simulation.md#what-the-negative-controls-found) and [models](../models.md#what-the-negative-controls-showed). When you add a check, break the code once and watch it fail.

## Limits

- Models are bounded: one order, one SKU, a handful of faults. A bug that needs more is not found. Their bounds are written beside each model.
- Models and simulation check the pure core and a fake world, not your infrastructure. The `pg` and broker suites cover real systems for the cases they name.
- A fake is only as good as its contract ([4. Ports and adapters](4-ports-and-adapters.md)).

## In the code

- [`checkout.tla.ts`](../../src/modules/checkout/checkout.tla.ts) and the other models, [`src/app/testkit/simulation/`](../../src/app/testkit/simulation/simulation.ts), [`checkout.test.ts`](../../src/modules/checkout/checkout.test.ts)
- [`scripts/trace-to-fixture.mjs`](../../scripts/trace-to-fixture.mjs): turns a model counterexample into a regression test.
- Next: [8. Every channel has one owner](8-channel-ownership.md).
