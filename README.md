# pure-fp-backend

> A TypeScript backend framework where every operation (HTTP routes, event and queue listeners, jobs, schedules, WebSocket messages) is a pure-functional workflow, run durably when it needs to be. Workflows compose, survive crashes, replay for debugging, test without mocks, and are model-checked before they ship.

*Durable business processes, verified.*

**Status:** work in progress. This is a teaching repo that builds the idea end to end with a checkout example.

Everything below describes the design. Phases 0–8 exist today: the pure domain, the workflow runtime (ephemeral and durable, with workers, leases, sticky execution, child workflows, versioning and cron), Postgres adapters with an outbox relay, an HTTP app run as process roles, a crash-and-resume demo, a debugging CLI, and TLA-ts models of the critical protocols. Later phases are marked **planned**. See [`docs/running.md`](docs/running.md) to run it and [`docs/models.md`](docs/models.md) for the models.

## The idea in one paragraph

Separate deciding from doing. Business logic never performs a side effect: it only *describes* the effect it wants as a plain request object (`{ type: "CapturePayment", orderId, amountCents }`), and a separate interpreter carries the request out. That one property is what the rest of the repo is built on. Because a request is data, the interpreter can execute it for real, answer it from a recorded history, hand it to an in-memory fake, or let a model checker try every possible answer. A workflow's state is just the list of requests it made and the results it got, so it can be stored, resumed after a crash and replayed for debugging. Tests need no mocks, because the same workflow runs against a fake interpreter. One idea, many interpreters.

## A sketch

Illustrative only: this API is not built yet.

```ts
function* checkout(input: CheckoutInput) {
  const order = yield { type: "CreateOrder", cart: input.cart };

  // If a later step fails, the runner releases the hold.
  const hold = yield* withCompensation(
    { type: "ReserveInventory", orderId: order.id },
    (hold) => ({ type: "ReleaseHold", holdId: hold.id }),
  );

  yield { type: "CapturePayment", orderId: order.id, amountCents: order.totalCents, hold };
  yield { type: "EmitEvent", name: "OrderPaid", orderId: order.id };
  return order.id;
}
```

The function yields requests and returns a result; it never calls a database, a payment provider or a clock. A workflow that undoes earlier steps when a later one fails, like this one, is called a *saga*.

## Principles

1. **Operations return descriptions of work.** Every operation is a workflow that yields plain request objects. Only the framework's runner carries them out.
2. **Decisions are plain pure functions.** `decide(state, command) -> events` and `evolve(state, event) -> state` live in `core/`, do no I/O and are what the model checker explores.
3. **A workflow is a generator, and its state is its history.** It yields requests, and its state is the list of `{ request, result }` entries so far. A pure `replay(workflow, history)` rebuilds where it is. Every operation is a workflow, including routes, consumers, jobs, schedules and reads. Durability is chosen per workflow: *ephemeral* workflows run in memory with no stored history, *durable* ones persist it.
4. **Ports and adapters.** Each port has live, in-memory and fault-injecting adapters, so the same workflow runs against all three.
5. **The outbox is the only way events leave.** The domain write and the outbox row commit in one transaction, and a relay publishes the rows. The mirror image, the inbox, deduplicates incoming messages.
6. **The build enforces purity.** Lint rules keep `core/` free of dependencies, `throw` and mutation, and ban `Date.now`, `Math.random`, ID generation and I/O globals there. Time and randomness arrive as requests, so they are recorded and replayable.
7. **A ladder of verification.** Types, example tests on in-memory adapters, property tests, seeded fault-injection simulation, then TLA-ts models of the critical protocols. Each rung catches what the one below it cannot.
8. **Every channel has one owner.** Commands come in through the receiver's API, events go out through the owner's stream, and nobody writes into another service's broker resources.
9. **The runtime is an internal detail.** Users write workflows and, at most, adapters. The public API does not expose the effect library the interpreter is built on (Effect), so it can be replaced later.

## Architecture

```
  entry points     HTTP routes · consumers · jobs · schedules · WebSocket · CLI · MCP
        |          decode the trigger into an input, encode the result as a reply or ack
        v
  workflows        generators that yield requests          (pure; ephemeral or durable)
        |          a request is plain data
        v
  interpreter      carries out requests, records history   (the only impure core of the runtime)
        |
        v
  adapters         Postgres · in-memory · fault-injecting · Kafka · RabbitMQ

  core/            pure domain used by every layer above: types, decide/evolve, replay
```

Planned folder layout:

```
core/        pure domain: types, decide/evolve, workflows (call, replay, the checkout saga); zero dependencies
app/         services, ports, interpret / runWorkflow
adapters/    pg | memory | faulty | kafka
http/        API definitions and handlers
relay/       outbox -> event bus
models/      TLA-ts models (*.tla.ts)
test/        unit, property, simulation
docs/        one page per principle
```

Only `core/` and `test/` exist today.

## Verification ladder

Each rung is cheap to run and catches a different class of bug. Every rung exists; see [`docs/simulation.md`](docs/simulation.md) for the simulation.

1. **Types.** Branded ids and money, discriminated unions, and capability tokens (a payment can only be captured with a `Hold` that only the reservation step returns).
2. **Example tests** on in-memory adapters. Given a history, assert on the next request.
3. **Property tests** with fast-check, for example that every table row round-trips to a domain value and back.
4. **Seeded simulation.** Random faults injected into the interpreter, relay, workers and consumers, reproducible from a seed.
5. **TLA-ts models.** Exhaustive exploration of every interleaving, timeout and crash, against invariants such as "a customer is charged at most once".

The headline demo: a payment adapter that forgets to forward the framework's idempotency key to the provider. The checkout example and property tests pass, because their fake world never repeats a step. TLA-ts finds the one sequence that goes wrong: reserve stock, the provider charges, the process dies before the capture is recorded, the capture runs again and the customer is charged twice. The model runs the real `captureCall`, prints that trace, `scripts/trace-to-fixture.mjs` turns it into a regression fixture, and forwarding the key makes both the model and the fixture pass. [docs/planted-bug.md](docs/planted-bug.md) tells it in full and shows how to reproduce it.

## Roadmap

Phases are built in order. Each one ships with its tests and a docs page.

- [x] **Phase 0, repo setup:** this README, pnpm, TypeScript, CI, and lint rules that enforce purity.
- [x] **Phase 1, pure core:** orders and inventory as `decide` and `evolve`, a `Result` type, branded types, unit and property tests.
- [x] **Phase 2, first TLA-ts model:** the order state machine and its invariants, checked in CI.
- [x] **Phase 3, shell and ephemeral workflows:** ports, in-memory adapters, the interpreter, and HTTP routes run as ephemeral workflows.
- [x] **Phase 4, durable workflow core:** `replay` over request/result histories, the checkout saga, composition (sub-workflows, parallel branches, compensation, timers, signals), and the replay model.
- [x] **Phase 5, Postgres, outbox and relay:** Postgres adapters, optimistic concurrency, the outbox relay, contract tests, and models of the relay and of two checkouts racing for the last unit.
- [x] **Phase 6, durable jobs and scheduler:** a Postgres workflow store, workers with leases, delayed jobs, cron, signals, child workflows, versioning, and a crash-and-resume demo.
- [x] **Phase 7, the planted bug:** the double charge, the TLA-ts counterexample and the fix.
- [x] **Phase 8, seeded fault-injection simulation** of the interpreter, relay, workers and consumers.
- [ ] **Phase 9, brokers:** Kafka and RabbitMQ consumers with an inbox, and an end-to-end smoke test.
- [ ] **Phase 10, more interfaces, same workflows:** WebSocket (with a second planted bug, a snapshot race), an MCP server and a CLI.
- [ ] **Phase 11, extract the framework** as an npm package: runtime, entry-point binding table, code generation, test kit and lint preset.
- [ ] **Phase 12, pluggable durability backends:** per-workflow ephemeral, embedded or external engines, including running the checkout saga on Temporal.

Planned documentation is indexed in [`docs/README.md`](docs/README.md).

## When to use this, and when not to

- **Good fit:** money movement, inventory and booking, and multi-step flows that span services, where a half-finished operation costs real money and "it usually works" is not enough.
- **Good fit:** systems where you must answer "what exactly happened to this order?" after the fact. Stored histories make that a lookup, not an investigation.
- **Poor fit:** CRUD-heavy apps. If most endpoints read a row and write a row, a conventional framework gets you there with less ceremony.
- **Poor fit:** an MVP racing to market. The guarantees pay off over the life of a system, and the up-front cost is real.
- **Cost:** a learning curve. Writing workflows as generators, keeping them deterministic and making every request idempotent is a different discipline from calling services directly.
- **Cost:** ceremony. Ports, requests and mappers are boilerplate today. Code generation (Phase 11) aims to remove much of it, and until it exists the repo does not claim to.

Guarantees have limits. Results are at-least-once plus idempotency, outcomes after a timeout are resolved by retrying with the same key or reconciling with the provider, and models check only the pure core and a fake world, not your real infrastructure.

## Development

Requires Node 26 and pnpm 10 (pinned via [Volta](https://volta.sh) in `package.json`).

```sh
pnpm install
pnpm check   # typecheck + lint + dependency rules + tests + TLA-ts models (no Docker needed)
```

The Postgres tests need a database:

```sh
docker compose up -d db   # postgres:17 on localhost:55432 (user, password and database: pfb)
pnpm db:migrate           # apply adapters/pg/migrations
pnpm test:pg              # test/pg/**, against DATABASE_URL (default postgres://pfb:pfb@127.0.0.1:55432/pfb)
```

After changing a table in `adapters/pg/schema/`, run `pnpm db:generate` to write the migration.

## License

No license yet: the source is public to read, but all rights are reserved.
