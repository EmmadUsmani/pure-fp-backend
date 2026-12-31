# Where state lives

A system without variables still has state. The question is where it goes. In this repo each kind of state has one home, and the home decides how it is read, changed and recovered.

| State | Lives in | Changed by | Recovered by |
|---|---|---|---|
| A workflow's progress | its history, in the workflow store | appending `{ path, request, result }` | [replay](replay.md) |
| A domain entity (an order, a stock item) | a row, with a `version` | `decide` then `evolve`, saved with a version check | reading the row |
| Events that others need to hear | the outbox table | inserted in the entity's transaction | the relay publishes unsent rows |
| Whether a request already ran | `processed_requests` | inserted with the write | a repeat reads the stored result |
| Processes, connections, caches, timers | memory of one process | the shell | rebuilt on start; never trusted |

## Folds: state is what you get from folding events

The simplest pure state is a fold. `evolve(state, event)` takes one event, and a sequence of events folds into a state:

```ts
const next = events.reduce(evolve, order)    // src/modules/orders/workflows.pure.ts
```

A workflow's own state is also a fold: the history is the list of results, and "where the workflow is" is `replay` folded over it. A local variable in a workflow body is derived from results already received, so it can be rebuilt by running the body again. A workflow therefore needs no storage of its own. Only the list of answers is kept.

## Entities: stored state, read, decide, save

Orders and stock are not event-sourced. The row stores the *current state* and a `version`, and the events a save produced are written to the outbox for others to read. A command is handled by [`handleOrderCommand`](../../src/modules/orders/workflows.pure.ts):

1. Load the state and its version.
2. `decide` against that snapshot.
3. Save the new state with `expectedVersion`. The store accepts it only if the stored version is still the one that was loaded; otherwise it answers `VersionConflict`.
4. On a conflict, load again and re-decide, up to three times.

This is **optimistic concurrency**, and it follows from decisions being made on a snapshot. Because `decide` is pure, re-running it on a newer snapshot is safe. Two checkouts racing for the last unit of stock both load version 4; one save wins, the other gets a conflict, reloads, and finds the stock gone. The stock-race model explores every interleaving of exactly that ([models](../models.md#stock-race-srcmodulesinventorystockracetlats)).

Pessimistic locking (`SELECT ... FOR UPDATE`) is available in Postgres for a row that many requests update at once, but nothing here uses it for entities. The outbox and the workflow store use `FOR UPDATE SKIP LOCKED` to claim work, which is a different job.

## The database is mutable state, and that is fine

Pure code does not make the world immutable. It keeps the mutation behind a port. A request such as `orders/Save` is a description of a state change; the adapter performs it. The in-memory adapters use a `Map` and a counter ([`versionedStore`](../../src/shared/memoryVersionedStore.ts)); the Postgres adapters use tables. The workflow does not know which.

What the repo asks of that mutable state:

- Every write is a compare-and-set or an idempotent insert, so a repeated request cannot do harm.
- Every write that others must hear about commits with its outbox row.
- Reads come from the owner. A service that needs to know whether an order is paid asks the service that owns orders, or reads the event stream the owner publishes ([8. Every channel has one owner](../principles/8-channel-ownership.md)). Reading a copy another service keeps is eventually consistent and may be behind.

## Naturally stateful things

Connections, caches, a lease flag, a polling loop and a consumer's position in a topic are state of a process, and they are not part of any workflow. The code keeps them in the shell and treats them as disposable:

- The worker's in-memory generator for an instance (sticky execution) is a cache of what replay would produce. Lose it, and replay rebuilds it.
- The relay and consumers keep nothing that is not also in the database or the broker: position lives in `sent_at`, in committed offsets and acknowledgements.
- A lease is a flag in the database with an expiry. A worker holds a local `held` boolean that renewal updates, and it stops writing the moment the flag goes false ([`worker.ts`](../../packages/framework/src/runtime/worker.ts)).

Where a long-lived stateful protocol is needed, the pattern is a **pure state machine plus a thin shell**: write the protocol as a pure function `(state, input) -> (state, outputs)` in a `.pure.ts` file, and let the shell hold the one mutable cell that stores the current state and apply the function to each input. The [live order socket](../live.md) is a protocol written this way, folded over the stream of messages. The shape is the same as `evolve`, and it can be model-checked the same way.

A mutable reference is acceptable when it holds a state whose every change goes through a pure transition function. It is a problem when code mutates it directly from several places.

## What is not state

Time and randomness are not state. They come in as requests (`Now`, `NewId`), are recorded, and replay as the same values ([requests](requests.md)).

## Limits

- Optimistic concurrency can starve under heavy contention: after three attempts the caller gets `TooMuchContention`. The checkout treats that as transient and retries with backoff.
- Reading your own writes across a service boundary is not guaranteed. Read from the owner.
- A snapshot decision can be stale by the time it saves; only the version check makes that safe.

Related: [3. Workflows are generators, and their state is their history](../principles/3-workflows-and-history.md), [2. Decisions are plain pure functions](../principles/2-pure-decisions.md).
