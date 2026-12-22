# 9. The runtime is an internal detail

The interpreter is built on [Effect](https://effect.website), a TypeScript library for typed, composable effects. It does real work in `app/`: timeouts, retries with backoff, tracing spans, bounded concurrency, SQL transactions. But Effect is not part of the API a user writes against. Users write workflows and, at most, adapters, and neither mentions Effect.

## What a user touches

| You write | Its type | Mentions Effect? |
|---|---|---|
| A workflow | `function*(input)` yielding `Request`, from [`core/`](../../packages/framework/src/core/workflow/workflow.ts) | no, and `core/` imports no library at all |
| A request type | `defineRequest<Payload, E, A>()("Type")` | no |
| An adapter | `async (payload, context) => Result<E, A>` ([`Handler`](../../app/runtime/handler.ts)) | no |
| A workflow store | an interface of `Promise`-returning methods ([`WorkflowStore`](../../app/runtime/workflowStore.ts)) | no |
| A route or consumer schema | a [Standard Schema](https://standardschema.dev) ([`StandardSchemaV1`](../../app/http/standardSchema.ts)) | no |

And what you call to run things returns a `Promise`:

```ts
runEphemeral(workflow, input, { handlers }): Promise<RunResult<O>>
createDurableRuntime({ workflows, store, handlers }): DurableRuntime   // start, signal, tick, advance: all Promises
createWorker({ ... }): DurableWorker                                   // runOnce, start, stop: Promises
```

[`createDurableRuntime`](../../app/runtime/durable.ts) documents it in its own comment: *"Effect runs the interpreter inside; none of it appears in this signature."*

## Where Effect lives

Only in the shell, and only behind those signatures:

- [`app/runtime/interpret.ts`](../../app/runtime/interpret.ts): wraps a handler's promise with `Effect.tryPromise`, applies `Effect.timeout` and an exponential `Effect.retry`, runs the items of an `All` with `Effect.forEach`, and adds a span per request and per workflow.
- [`app/runtime/advance.ts`](../../app/runtime/advance.ts) and [`runEphemeral.ts`](../../app/runtime/runEphemeral.ts): the loops that step a workflow, written as Effect generators and run to a `Promise` at the edge with `Effect.runPromise`.
- [`app/db/`](../../app/db/database.ts): SQL transactions on `@effect/sql-pg`, hidden behind `Database.transaction(work)`. The Drizzle query builder only compiles SQL; the Effect client runs it ([`bridge.ts`](../../app/db/bridge.ts)).
- [`app/relay/relay.ts`](../../app/relay/relay.ts): `LISTEN/NOTIFY` and the supervise loop. [`app/http/createApp.ts`](../../app/http/createApp.ts): the HTTP server. [`scheduler.ts`](../../app/runtime/scheduler.ts): cron parsing.
- [`http/schemas.ts`](../../http/schemas.ts): the example app writes its route schemas with Effect's `Schema` and hands them over as Standard Schemas. Any Standard Schema library would do.

Two helpers, `runEphemeralTraced` and `createDurableRuntimeTraced`, take an Effect `Tracer` so tests can capture spans. They are marked internal and are not exported from [`app/runtime/index.ts`](../../app/runtime/index.ts).

## Why

- **It can be replaced.** The workflow format is data. A different engine needs a different interpreter, not different workflows. The planned Phase 12 runs the same workflows on other durability backends, Temporal among them (planned, not built).
- **Workflows stay readable.** A generator that yields requests is shorter and flatter than the same logic in a library's effect type, and a reader needs no Effect knowledge to follow the checkout.
- **Every library is Promise-based.** Adapters wrap database drivers, Kafka and AMQP clients and `fetch`. Making users return `Promise` means making no one learn a second abstraction to write one.
- **Effect is a good fit for the shell and a poor one for the domain.** Retries, timeouts, scopes and tracing are exactly what it is for. The domain's rules are better as plain functions ([2. Decisions are plain pure functions](2-pure-decisions.md)).

## Seeing the boundary

A handler is where a user's code meets the interpreter. This one is the whole adapter for a request, with no library in sight:

```ts
handler(Now, async () => ok({ epochMillis: Date.now() }))   // app/runtime/builtins.ts
```

The interpreter calls it inside `Effect.tryPromise`, passes an `AbortSignal` that fires on timeout, retries a rejection with backoff and turns exhaustion into `Unavailable`. The handler returns a `Promise` of a `Result` and nothing else. The same function is used unchanged by the live worker, by [`faulty`](../../adapters/faulty/handlers.ts) and by the simulation.

## Limits

- It is a policy, not a type-level guarantee. A future change could leak an Effect type into an exported signature; review keeps it out.
- The dependency is real: the repo pins `effect`, `@effect/sql-pg` and `@effect/platform-node`. Replacing Effect means rewriting the shell (`app/`), and nothing in `core/`.
- The example HTTP schemas use Effect's `Schema`, so an app copied from the example inherits that choice until it swaps it.

## In the code

- [`app/runtime/index.ts`](../../app/runtime/index.ts): the public runtime surface.
- [`package.json`](../../package.json): the dependencies; `core/` has none ([6. The build enforces purity](6-enforced-purity.md)).
- Back to the [principles index](../README.md#principles).
