# When to use this, and when not to

This is a teaching repo, not a product, but the question is fair for the idea: when is a backend where every operation is a replayable workflow worth its cost? The honest answer is "less often than the enthusiasm suggests".

## A good fit

- **Money movement.** A charge, a refund, a transfer. A half-finished operation costs real money, and "it usually works" is not enough. The checkout in this repo is this case: a capture that gets no answer may have charged, and the system has to resolve that instead of guessing.
- **Inventory and booking.** Two buyers, one last unit, one hotel room, one appointment slot. Holds, compensation and optimistic concurrency are first-class here, and the stock-race model checks the race ([models](../models.md)).
- **Multi-step flows across services.** Reserve here, charge there, notify somewhere else, with timeouts and waits in between (a payment that may take 30 minutes). A workflow that parks costs nothing while it waits and resumes on a signal.
- **"What exactly happened to this order?"** Stored histories turn an investigation into a lookup: `workflow:inspect` shows every request and answer in order, and `workflow:replay --what-if` asks what would have happened had one answer differed.
- **Rules worth proving.** Where "at most one charge" must hold in every interleaving, the model checker pays for itself.

## A poor fit

- **CRUD-heavy apps.** If most endpoints read a row and write a row, a conventional framework gets there with less ceremony. Describing `GET /orders/:id` as a workflow adds layers and buys little.
- **An MVP racing to market.** The guarantees pay off over the life of a system. The up-front cost (ports, request types, mappers, a different discipline) is real, and the requirements are likely to change under you.
- **Very high-volume, low-value work.** Every durable step is a database write and every request goes through an interpreter. Fire-and-forget logging or analytics at high throughput belongs on a stream or queue built for it.
- **Teams without appetite for the discipline.** Determinism, idempotent requests and versioning in-flight workflows are habits. A team that will not keep them gets the costs without the guarantees.
- **Ecosystem-bound projects.** If you need an admin UI, auth, an ORM with a decade of plugins, or a hiring pool that already knows the framework, you will give those up.

## Compared with conventional frameworks

A generalised comparison, from what each is known for rather than from a benchmark. Every cell for the other frameworks has exceptions, and most gaps in a column can be filled with libraries, which is the point: the question is what you get by default.

| | This repo | Express / Fastify | Rails / Django | Spring Boot |
|---|---|---|---|---|
| Time to first CRUD endpoint | slow: a request type, a handler, a mapper, a route | fast | fastest: scaffolds, ORM, admin | moderate |
| Batteries (auth, ORM, admin, mailers) | few: Postgres adapters, HTTP, relay, consumers | bring your own | many | many |
| Effects and errors in types | yes: `Outcome<R>`, `Result` | no, exceptions and `any` at the edges | no (Django, Rails) | checked exceptions only |
| Dependency injection | handler sets chosen at start (no container) | by hand or a library | by convention | built-in container |
| Tests without a database or mocks | yes: a workflow runs against a function | with mocks or a test database | usually a test database | with mocks or test slices |
| Crash-safe multi-step flows | built in: durable workflows, resumable by replay | none; add a queue or workflow engine | job queues give retries; flows are your problem | add Spring Batch, Camunda, Temporal and the like |
| Exactly-once effects | not offered: at-least-once plus idempotency, stated | no | no | no |
| Cancellation | a signal a workflow can await; a timeout `AbortSignal` per step | per request, by hand | per request | per request |
| Model checking the real code | yes, for the pure core and workflows | no | no | no |
| Ecosystem and hiring | tiny; this repo, TypeScript and a niche idea | very large | very large | very large |
| Throughput | not benchmarked; a durable step is a database write | high | moderate | high |

"Exactly-once" is a row because it is often promised. No framework here offers it end to end; the useful property is safe retries, which this repo makes explicit and tests.

## A way to decide

Ask three questions.

1. Does a failure in the middle of an operation cost something you cannot just re-run? (Money, stock, a booking, a legal record.) If no, use a conventional framework.
2. Do you need to answer "what happened and why" after the fact, from data rather than logs? If no, the history is overhead.
3. Is there an invariant you would pay to prove? If no, the models and the simulation are decoration.

Two "yes" answers on a critical part of the system is the signal. A common outcome is mixed: ordinary CRUD in a conventional framework, and the checkout, ledger or booking core written this way. The pieces are separable; the pure core imports nothing, and the durable runtime only needs workflows and a store.

## Signs a conventional app has outgrown itself

You do not have to choose up front. These are the symptoms that point toward this style, so you can recognise them when they come:

- A support ticket that reads "the customer was charged but the order shows pending", and the investigation is reading logs from three services.
- A nightly reconciliation script that exists to repair what the request path got wrong.
- A retry that double-applies something because the first attempt had actually succeeded.
- A background job table with a `status` column, a cron to unstick rows, and a flag column for "retry me".
- A flow whose correct behaviour on a crash between step two and step three nobody can state.

Each is a hand-built version of something here: a history, an idempotency key, a lease and a compensation. The question is whether building them once, with the checks, beats growing them case by case.

## What you are signing up for

- **Idempotent requests and deterministic workflows**, forever. Every new request type needs an idempotency story.
- **Versioning in-flight workflows.** Deploys are no longer "replace the binary" for long-running instances ([replay](../concepts/replay.md#versioning)).
- **Wrapping every library at the edge.** There is no ORM that "just works" inside a workflow.
- **A smaller community.** Few people have run this style in TypeScript. The costs are catalogued in [what functional programming costs](fp.md).

Related: [why TypeScript](why-typescript.md), [Redux Saga compared](redux-saga.md).
