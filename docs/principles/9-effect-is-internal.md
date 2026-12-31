# 9. The runtime is an internal detail

The interpreter is built on [Effect](https://effect.website), a TypeScript library for typed, composable effects. It does real work in the framework package's shell (`packages/framework/src/runtime`, `http`, `db`, `outbox`): timeouts, retries with backoff, tracing spans, bounded concurrency, SQL transactions. But Effect is not part of the API a user writes against. Users write workflows and, at most, adapters, and neither mentions Effect.

## What a user touches

| You write | Its type | Mentions Effect? |
|---|---|---|
| A workflow | `function*(input)` yielding `Request`, from [`core/`](../../packages/framework/src/core/workflow/workflow.pure.ts) | no, and `core/` imports no library at all |
| A request type | `defineRequest<Payload, E, A>()("Type")` | no |
| An adapter | `async (payload, context) => Result<E, A>` ([`Handler`](../../packages/framework/src/runtime/handler.ts)) | no |
| A workflow store | an interface of `Promise`-returning methods ([`WorkflowStore`](../../packages/framework/src/runtime/workflowStore.ts)) | no |
| A route or consumer schema | a [Standard Schema](https://standardschema.dev) ([`StandardSchemaV1`](../../packages/framework/src/http/standardSchema.ts)) | no |

And what you call to run things returns a `Promise`:

```ts
runEphemeral(workflow, input, { handlers }): Promise<RunResult<O>>
createDurableRuntime({ workflows, store, handlers }): DurableRuntime   // start, signal, tick, advance: all Promises
createWorker({ ... }): DurableWorker                                   // runOnce, start, stop: Promises
```

[`createDurableRuntime`](../../packages/framework/src/runtime/durable.ts) documents it in its own comment: *"Effect runs the interpreter inside; none of it appears in this signature."*

## Where Effect lives

Only in the shell, and only behind those signatures:

- [`packages/framework/src/runtime/interpret.ts`](../../packages/framework/src/runtime/interpret.ts): wraps a handler's promise with `Effect.tryPromise`, applies `Effect.timeout` and an exponential `Effect.retry`, runs the items of an `All` with `Effect.forEach`, and adds a span per request and per workflow.
- [`packages/framework/src/runtime/advance.ts`](../../packages/framework/src/runtime/advance.ts) and [`runEphemeral.ts`](../../packages/framework/src/runtime/runEphemeral.ts): the loops that step a workflow, written as Effect generators and run to a `Promise` at the edge with `Effect.runPromise`.
- [`db/`](../../packages/framework/src/db/database.ts): SQL transactions on `@effect/sql-pg`, hidden behind `Database.transaction(work)`. The Drizzle query builder only compiles SQL; the Effect client runs it ([`bridge.ts`](../../packages/framework/src/db/bridge.ts)).
- [`packages/framework/src/outbox/relay.ts`](../../packages/framework/src/outbox/relay.ts): `LISTEN/NOTIFY` and the supervise loop. [`packages/framework/src/http/createApp.ts`](../../packages/framework/src/http/createApp.ts): the HTTP server. [`scheduler.ts`](../../packages/framework/src/runtime/scheduler.ts): cron parsing.
- [`src/shared/wire.ts`](../../src/shared/wire.ts): the example app writes its route schemas with Effect's `Schema` and hands them over as Standard Schemas. Any Standard Schema library would do.

Two helpers, `runEphemeralTraced` and `createDurableRuntimeTraced`, take an Effect `Tracer` so tests can capture spans. They are marked `@internal`: not exported from [`packages/framework/src/runtime/index.ts`](../../packages/framework/src/runtime/index.ts), and stripped from the published declarations.

## The public entry points

The package exposes one entry point per concern, so an app imports only what it runs:

| Entry point | Holds | Peer dependencies it needs |
|---|---|---|
| `@pure-fp-backend/framework` | the pure core | none |
| `.../runtime` | interpreter, durable runtime, worker, scheduler, handlers, the store port | none (`effect` is a dependency) |
| `.../http`, `.../db`, `.../outbox`, `.../dedup` | HTTP app, Postgres layer and migrations, the outbox and its relay, request deduplication | `drizzle-orm` (all but `http`) |
| `.../module` | feature modules: `defineModule`, the drivers, `createBackend` | `drizzle-orm` |
| `.../mcp` | the MCP server | `@modelcontextprotocol/sdk` |
| `.../consumers`, `.../consumers/kafka`, `.../consumers/rabbit` | message handling, then one entry per broker | `@platformatic/kafka` or `rabbitmq-client`, for the broker's entry only |
| `.../workflow-store/{memory,db,faulty}`, `.../event-bus/{memory,kafka,faulty}` | the workflow store and event bus drivers | `drizzle-orm` (db), `@platformatic/kafka` (kafka) |
| `.../testing`, `.../testing/db`, `.../cli`, `.../eslint` | test kit (with handler fault injection), debugging commands, lint preset | `vitest`, `fast-check` (testing); `eslint` (preset) |

[`publicApi.test.ts`](../../packages/framework/publicApi.test.ts) builds the package and checks every one of them: no declaration reachable from the entry point imports `effect`, and every package its declarations import is a dependency or a declared peer. The policy below is no longer only review, and the test has no exceptions: a WebSocket route is a callback interface ([`WebSocketLike`](../../packages/framework/src/http/websocket.ts), `send` returning a `Promise` and `onMessage` / `onClose` listeners) that `http/` adapts to Effect's `Socket` internally, in [`serveSocketRoute.ts`](../../packages/framework/src/http/serveSocketRoute.ts).

## Why

- **It can be replaced.** The workflow format is data. A different engine needs a different interpreter, not different workflows. The planned Phase 12 runs the same workflows on other durability backends, Temporal among them (planned, not built).
- **Workflows stay readable.** A generator that yields requests is shorter and flatter than the same logic in a library's effect type, and a reader needs no Effect knowledge to follow the checkout.
- **Every library is Promise-based.** Adapters wrap database drivers, Kafka and AMQP clients and `fetch`. Making users return `Promise` means making no one learn a second abstraction to write one.
- **Effect is a good fit for the shell and a poor one for the domain.** Retries, timeouts, scopes and tracing are exactly what it is for. The domain's rules are better as plain functions ([2. Decisions are plain pure functions](2-pure-decisions.md)).

## Seeing the boundary

A handler is where a user's code meets the interpreter. This one is the whole adapter for a request, with no library in sight:

```ts
handler(Now, async () => ok({ epochMillis: Date.now() }))   // packages/framework/src/runtime/builtins.ts
```

The interpreter calls it inside `Effect.tryPromise`, passes an `AbortSignal` that fires on timeout, retries a rejection with backoff and turns exhaustion into `Unavailable`. The handler returns a `Promise` of a `Result` and nothing else. The same function is used unchanged by the live worker, by [`faulty`](../../packages/framework/src/testing/faults/handlers.ts) and by the simulation.

## Limits

- The declaration check covers the entry points above, with no exception; a new entry point has to be added to the package's export maps, and the test covers it from then on.
- The dependency is real: the repo pins `effect`, `@effect/sql-pg` and `@effect/platform-node`. Replacing Effect means rewriting the shell (`packages/framework/src/runtime` and its neighbours), and nothing in `core/`.
- The example HTTP schemas use Effect's `Schema`, so an app copied from the example inherits that choice until it swaps it.

## In the code

- [`packages/framework/src/runtime/index.ts`](../../packages/framework/src/runtime/index.ts): the public runtime surface.
- [`package.json`](../../package.json): the dependencies; `core/` has none ([6. The build enforces purity](6-enforced-purity.md)).
- Back to the [principles index](../README.md#principles).
