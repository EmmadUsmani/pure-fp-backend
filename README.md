# pure-fp-backend

> A TypeScript backend framework where every operation (HTTP routes, event and queue listeners, jobs, schedules, WebSocket messages) is a pure-functional workflow, run durably when it needs to be. Workflows compose, survive crashes, replay for debugging, test without mocks, and are model-checked before they ship.

*Durable business processes, verified.*

**Status:** work in progress. This is a teaching repo that builds the idea end to end with a checkout example.

Everything below describes the design. Phases 0–11b exist today: the framework as a workspace package (`@pure-fp-backend/framework`, with code generation, a test kit, a lint preset and a workflow dashboard), the pure domain, the workflow runtime (ephemeral and durable, with workers, leases, sticky execution, child workflows, versioning and cron), Postgres adapters with an outbox relay, Kafka and RabbitMQ consumers, an HTTP app run as process roles, the same workflows behind a WebSocket, an MCP server and a CLI ([`docs/interfaces.md`](docs/interfaces.md)), a crash-and-resume demo, a debugging CLI, and TLA-ts models of the critical protocols, all organised as feature modules. Phase 12 (pluggable durability backends, including Temporal) is **planned**. See [`docs/running.md`](docs/running.md) to run it and [`docs/models.md`](docs/models.md) for the models.

## The idea in one paragraph

Separate deciding from doing. Business logic never performs a side effect: it only *describes* the effect it wants as a plain request object (`{ type: "payments/Capture", orderId, amountCents, … }`), and a separate interpreter carries the request out. That one property is what the rest of the repo is built on. Because a request is data, the interpreter can execute it for real, answer it from a recorded history, hand it to an in-memory fake, or let a model checker try every possible answer. A workflow's state is just the list of requests it made and the results it got, so it can be stored, resumed after a crash and replayed for debugging. Tests need no mocks, because the same workflow runs against a fake interpreter. One idea, many interpreters.

## A sketch

Abridged from [`src/modules/checkout/workflows.pure.ts`](src/modules/checkout/workflows.pure.ts): the real workflow also reserves the stock, waits up to 30 minutes for the payment to be authorized and retries storage blips. The names and the shape are the real ones.

```ts
function* capture(order: Order, authorizationId: string, holds: NonEmptyArray<ReservedHold>) {
  // A request is plain data: nothing happens until an interpreter answers it.
  const captured = yield* call(
    CapturePayment.make({ orderId: order.id, authorizationId, amountCents: order.totalCents, holds }),
  )
  if (!captured.ok) return captured

  // If a later step fails, `saga` runs this undo: voiding the authorization refunds any charge.
  yield* compensateWith(() => call(VoidAuthorization.make({ authorizationId })))

  return yield* handleOrderCommand(order.id, { type: "MarkPaid", chargeId: captured.value.chargeId })
}

export const checkout = defineWorkflow(
  { name: "checkout", durability: "durable" },
  (input: CheckoutInput) => saga(checkoutSteps(input)), // checkoutSteps ends in capture(...)
)
```

`defineRequest` declares a request type once (`CapturePayment` is `defineRequest<Payload, Error, Value>()("payments/Capture")`). The generator yields requests with `call(Request.make(payload))` and gets each result back as a `Result`; it never calls a database, a payment provider or a clock. A workflow that undoes earlier steps when a later one fails, like this one, is called a *saga*.

## Principles

1. **Operations return descriptions of work.** Every operation is a workflow that yields plain request objects. Only the framework's runner carries them out.
2. **Decisions are plain pure functions.** `decide(state, command) -> events` and `evolve(state, event) -> state` live in `.pure.ts` files, do no I/O and are what the model checker explores.
3. **A workflow is a generator, and its state is its history.** It yields requests, and its state is the list of `{ request, result }` entries so far. A pure `replay(workflow, history)` rebuilds where it is. Every operation is a workflow, including routes, consumers, jobs, schedules and reads. Durability is chosen per workflow: *ephemeral* workflows run in memory with no stored history, *durable* ones persist it.
4. **Ports and adapters.** Each port has live, in-memory and fault-injecting adapters, so the same workflow runs against all three.
5. **The outbox is the only way events leave.** The domain write and the outbox row commit in one transaction, and a relay publishes the rows. The mirror image, the inbox, deduplicates incoming messages.
6. **The build enforces purity.** A dependency rule and lint rules keep pure code (`.pure.ts` files) free of dependencies, `throw` and mutation, and ban `Date.now`, `Math.random`, ID generation and I/O globals there. Time and randomness arrive as requests, so they are recorded and replayable.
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

  src/modules/     the example app, one folder per feature; `*.pure.ts` is what every layer above builds on
```

Folder layout:

```
packages/framework/     @pure-fp-backend/framework, the reusable part (see Packages)
  src/core/             pure (*.pure.ts): workflow API, replay, Result; zero dependencies
  src/runtime/          the interpreter, workers, scheduler and workflow-store port
  src/module/           defineModule, the drivers and createBackend
  src/http/             createApp: routes and WebSocket routes over Effect's HTTP server
  src/db/               database, transactions, migrations
  src/dedup/            dbHandler (idempotent writes) and the processed-requests table
  src/outbox/           the outbox table and writer, and the relay to the event bus
  src/consumers/        Kafka and RabbitMQ consumers with an inbox
  src/mcp/              the MCP server binding
  src/workflow-store/   memory | db | faulty drivers of the workflow store
  src/event-bus/        the EventBus port and its memory | kafka | faulty drivers
  src/testing/          the test kit
  src/cli/              the debugging CLI
  src/codegen/          `pfb-generate`: an entity's module folder from a Drizzle table
  src/dashboard/        the workflow dashboard
  src/eslint.ts         the purity lint preset
  migrations/           the framework's own tables
src/shared/             code more than one module uses: branded types, the storage types, wire schemas
src/modules/
  orders/               the order: decide, evolve, stores, the GET route and tool, the warehouse consumer
  inventory/            stock and holds: decide, evolve, stores, seeding
  payments/             the payment requests, the provider calls and the provider fakes
  checkout/             the process: place, cancel, pay and the checkout saga; owns no table
  live/                 the WebSocket hub: order events fanned out to open sockets
  maintenance/          the scheduled cleanup of processed requests
src/app/                the composition root: roles, shared HTTP/MCP/CLI wiring, migrations, simulation testkit
simulators/             stand-ins for the cart service and the warehouse
scripts/                the crash-and-resume demo, trace-to-fixture
examples/codegen-demo/  two module folders as `pfb-generate` writes them
docs/                   one page per principle, concept and interface
```

A module folder is flat. `index.ts` is its public surface and `index.pure.ts` the pure half of it. Around them sit the pure code (`*.pure.ts`), the adapters (`memory.ts`, `db.ts`, `db.schema.ts`, and `http.ts` and `mcp.ts` for its routes and tools), and the tests and TLA-ts models next to the code they check. Each module has a `module.ts` that names what it contributes (workflows, handlers per driver, routes, tools, consumers), and the app wires the modules to a driver with `createBackend` ([Modules](docs/concepts/modules.md)). A module has only the files it needs. A file ending in `.pure.ts` is pure and imports only other `.pure.ts` files and the framework's pure entry. dependency-cruiser also enforces three module rules: modules import each other only through their index, nothing depends on checkout, and neither modules nor `src/shared/` import `src/app/`. (Test helpers, `*.fixtures.ts`, and models are exempt where a rule would get in their way.)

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
- [x] **Phase 9, brokers:** Kafka and RabbitMQ consumers with an inbox, and an end-to-end smoke test.
- [x] **Phase 10, more interfaces, same workflows:** WebSocket (with a second planted bug, a snapshot race), an MCP server and a CLI.
- [x] **Phase 11, extract the framework** as a package (`packages/framework`): runtime, entry points, code generation (`pnpm generate`), test kit, lint preset and a workflow dashboard. Not published to npm yet.
- [x] **Phase 11b, feature modules:** the app and the framework are organised by feature, not by layer; purity is marked by the `.pure.ts` suffix; modules are declared with `defineModule` and wired with `createBackend`.
- [ ] **Phase 12, pluggable durability backends:** per-workflow ephemeral, embedded or external engines, including running the checkout saga on Temporal.

Planned documentation is indexed in [`docs/README.md`](docs/README.md).

## When to use this, and when not to

- **Good fit:** money movement, inventory and booking, and multi-step flows that span services, where a half-finished operation costs real money and "it usually works" is not enough.
- **Good fit:** systems where you must answer "what exactly happened to this order?" after the fact. Stored histories make that a lookup, not an investigation.
- **Poor fit:** CRUD-heavy apps. If most endpoints read a row and write a row, a conventional framework gets you there with less ceremony.
- **Poor fit:** an MVP racing to market. The guarantees pay off over the life of a system, and the up-front cost is real.
- **Cost:** a learning curve. Writing workflows as generators, keeping them deterministic and making every request idempotent is a different discipline from calling services directly.
- **Cost:** ceremony. Ports, requests and mappers are boilerplate; `pnpm generate entity` ([`docs/codegen.md`](docs/codegen.md)) generates most of it from a Drizzle table, but the domain type, `decide`/`evolve` and mapper details are still yours to write.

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
pnpm db:migrate           # apply the framework's migrations, then src/app/db/migrations
pnpm test:pg              # **/*.pg.test.ts, against DATABASE_URL (default postgres://pfb:pfb@127.0.0.1:55432/pfb)
```

After changing a table in a `src/modules/*/db.schema.ts`, run `pnpm db:generate` to write the migration.

### Packages

The repo is a pnpm workspace. `packages/framework` is `@pure-fp-backend/framework` (private for now). The example app at the root imports it like any consumer would, by subpath:

| Import | What it is |
|---|---|
| `@pure-fp-backend/framework` | the pure core: `defineWorkflow`, `call`, `replay`, `Result`, the combinators. No dependencies. |
| `.../runtime` | `runEphemeral`, `createDurableRuntime`, `createWorker`, `createScheduler`, `handler`, the `WorkflowStore` port, codecs, retry policies |
| `.../module` | `defineModule`, the memory and db drivers, `createBackend`: feature modules wired to a driver ([Modules](docs/concepts/modules.md)) |
| `.../http`, `.../mcp`, `.../consumers`, `.../consumers/kafka`, `.../consumers/rabbit` | the HTTP app, the MCP server and the broker consumers that run workflows |
| `.../db`, `.../dedup`, `.../outbox` | Postgres transactions and migrations (the framework's own tables), `dbHandler` (idempotent writes), the outbox and its relay |
| `.../workflow-store/{memory,db,faulty}`, `.../event-bus/{memory,kafka,faulty}` | the workflow store and event bus drivers |
| `.../testing`, `.../testing/db`, `.../cli` | the test kit (handler fault injection, seeded random, fake clock, the store contract suite, `replayCorpus`) and the `workflow:inspect` / `workflow:replay` commands |
| `.../eslint` | the lint preset that enforces purity (`purityRules`, `defineInPureFiles`) |

Effect stays inside the package; no declaration of these entry points imports it, except the socket route type in `.../http` ([principle 9](docs/principles/9-effect-is-internal.md)). Kafka, RabbitMQ, the MCP SDK, Vitest and fast-check are optional peer dependencies, so an app installs only the ones its subpaths need. In the workspace the exports point at the TypeScript sources; `pnpm --filter @pure-fp-backend/framework build` emits `dist/` with declarations, which `publishConfig.exports` points at.

The package migrates its own tables (`processed_requests`, the outbox, the `workflow` schema) from `packages/framework/migrations`; `createDatabase({ url, migrations })` applies them first and then the app's folder, each in its own migrations table. `pnpm db:migrate` runs both.

## License

No license yet: the source is public to read, but all rights are reserved.
