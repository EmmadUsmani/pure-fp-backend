# What functional programming buys, and what it costs

This repo uses a functional style on purpose, and it is easy to credit that style with things it did not do. This page separates what comes from functional programming from what comes from architecture or from durable execution, then lists the costs and the limits that no style removes.

## What it buys

The payoffs that only functional programming gives come from one move: **separating the description of an effect from its execution** ([principle 1](../principles/1-descriptions.md)). Once a workflow is a function from results to the next request, it can be run in several ways.

- **One workflow, many runners.** The same `checkout` runs in production, in history-based tests, under the seeded simulation and under the model checker. Planned: on an external engine such as Temporal ([Phase 12](../../README.md#roadmap), not built).
- **Model checking real code.** A pure transition is a TLA+ action. The models import `decide`, `evolve`, `replay` and the shipped checkout workflow, so the checker explores the code that ships, not a hand-written spec ([models](../models.md)).
- **Deterministic replay and simulation.** With time, randomness and ids as recorded requests, a stored history reproduces a run exactly, and one seed reproduces a simulated run line for line ([replay](../concepts/replay.md), [simulation](../simulation.md)).
- **Effects and errors in the types.** `call` returns `Outcome<R>`, so a workflow must handle every error its request can produce, including `Unavailable`. Illegal states are unrepresentable: a `PaidOrder` has a `chargeId`, a `PendingOrder` has no way to carry one, and a `switch` that misses a status does not compile.
- **Retries, timeouts and compensation as ordinary combinators.** `retryUntilOk`, `all`, `saga` and `withCompensation` are functions over generators, tested like any code, and they appear in the history like any step.
- **Tests without mocks.** A fake is a function from a request to an answer ([`drive`](../../packages/framework/src/core/workflow/drive.pure.ts)).

## What it does not buy

These are good, and this repo has them, but they come from architecture or patterns and work in any stack:

| Benefit | Comes from |
|---|---|
| Ports and adapters, swappable infrastructure | architecture ([4](../principles/4-ports-and-adapters.md)) |
| Outbox and inbox | a pattern ([5](../principles/5-outbox-and-inbox.md)) |
| Surviving a crash mid-flow | durable execution: store progress, resume elsewhere |
| One owner per channel | a rule ([8](../principles/8-channel-ownership.md)) |
| Idempotency keys, optimistic concurrency, leases | distributed-systems practice |
| Property tests, fault injection | testing technique |

Temporal, Restate and DBOS give crash-safe workflows to ordinary imperative code. The functional part is what makes the *verification* on top of them possible; the durability does not need it. If you do not want to model-check or replay-test, you can have most of the rest in a conventional language ([when to use this](when-to-use.md)).

## What it costs

- **An interpreter layer.** Every effect passes through request, handler and interpreter. This is separation rather than indirection (the workflow genuinely does not know who answers), but it is still code to write and a layer to debug. A reader tracing "what happens when I call `LoadOrder`" has to find the handler.
- **TypeScript cannot enforce purity.** Nothing marks a function pure or checks that a generator is deterministic. The repo uses lint rules and a dependency rule for pure code ([principle 6](../principles/6-enforced-purity.md)) and relies on replay and the models to catch the rest. That is a convention with tooling, not a guarantee.
- **No higher-kinded types, no do-notation.** TypeScript cannot abstract over a type constructor, so a generic `Monad` is out. Generators with `yield*` give the sequencing syntax. The price is signatures such as `Generator<Request, Result<E, A>, unknown>` everywhere and a `call` wrapper to recover the typed result.
- **Ceremony.** Each request type needs a definition, a handler per adapter, and for Postgres a mapper between rows and domain values and a contract test. The `Result` plumbing (`if (!loaded.ok) return loaded`) is repetitive. Code generation, planned for Phase 11, aims to remove much of it; until it exists, the repo does not claim to.
- **State needs a place.** Naturally stateful things (connections, caches, a lease flag) cannot live in a workflow. They are handled by folds, by references changed only through pure transitions, or by ports ([state](../concepts/state.md)).
- **The database is mutable state.** Pure code does not make persistence pure. It keeps the mutation behind a port, which is also where the bugs hide: the [planted bug](../planted-bug.md) is an adapter, not a workflow.
- **Every library is Promise-based.** Database drivers, broker clients and HTTP clients return promises and throw. They are wrapped once, at the edge, by the interpreter ([principle 9](../principles/9-effect-is-internal.md)).
- **A learning curve.** Writing generators, keeping them deterministic and making every request idempotent is a different discipline from calling services directly.

## Theoretical limits

These hold for any system built this way, and the repo documents them instead of hiding them.

- **The expression problem.** The request vocabulary is closed: adding an operation means every interpreter and adapter must learn it. Functional code makes adding a new *function* over existing data cheap and adding a new *data variant* costly, and the reverse for objects. It is a trade, not a flaw. Generic interpreters derived from ports are planned as part of code generation, not as a fix.
- **Determinism admits the world only through recorded requests.** Anything the workflow reads from outside must come in as a request and be recorded, or replay diverges.
- **Decisions run on a snapshot.** `decide` sees the state as it was loaded. By the time it saves, the state may have changed. Hence optimistic concurrency: save with the version you loaded, and retry on a conflict ([state](../concepts/state.md)).
- **Types track which services, not ordering.** A capability token can force "reserve before capture" ([principle 7](../principles/7-verification-ladder.md#1-types)), and state types (`ReservedOrder` to `PaidOrder`) can force a transition order. "At most once" cannot be expressed: it needs linear or affine types, which TypeScript lacks, so it stays with idempotency keys and the models.
- **Replay cost grows with history.** Sticky execution avoids replaying on every step, and `continueAsNew` bounds a long-lived history. Neither makes replay free ([replay](../concepts/replay.md#when-it-runs)).
- **Code is the schema of its histories.** Changing what a workflow yields invalidates stored histories. Versioning is the cost of durability: record the request, fail loudly on `nonDeterminism`, pin and drain versions, `patched` markers, and a replay corpus in CI ([`replayCorpus`](../../packages/framework/src/testing/replayCorpus.ts)) ([replay](../concepts/replay.md#versioning)).
- **At-least-once plus idempotency, never exactly once.** A step can run twice, so it must be safe to repeat. An outcome that is indeterminate after a timeout (the charge may have happened) is resolved by retrying with the same key, or by reconciling with the provider: the checkout voids the authorization when a capture gets no answer ([sagas](../concepts/sagas.md)).
- **Sagas lack isolation.** Other work sees a saga's intermediate states. The domain handles it with pending states and semantic locks, such as holds on stock ([sagas](../concepts/sagas.md#what-a-saga-does-not-give-you)).
- **Verification is bounded, and fakes are fakes.** Models explore a small world up to stated bounds and check the pure core and a fake world, not your infrastructure. A fake provider can disagree with the real one, so the adapters share contract tests ([principle 4](../principles/4-ports-and-adapters.md)).
- **Eventual consistency across services.** A read of another service's data can be behind. Read from the owner.

## The honest summary

Functional programming here buys *verifiability*: one workflow that can be replayed, simulated and model-checked. Architecture buys the structure, and durable execution buys crash recovery. If you only need the last two, the cost of the first may not be worth paying.

Next: [when to use this](when-to-use.md), [why TypeScript](why-typescript.md).
