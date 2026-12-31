# 3. Workflows are generators, and their state is their history

A workflow is a generator function. It yields requests, receives their results and returns an output:

```ts
export const getOrder = defineWorkflow(
  { name: "orders.get" },
  function* (input: { orderId: OrderId }) {
    const loaded = yield* call(LoadOrder.make({ orderId: input.orderId }))
    if (!loaded.ok) return loaded
    return loaded.value.order === undefined ? err({ tag: "OrderNotFound" }) : ok(loaded.value.order)
  },
)
```

[`defineWorkflow`](../../packages/framework/src/core/workflow/workflow.pure.ts) takes a `name`, a `version` (default 1), a `durability` (default `"ephemeral"`) and the body.

## State is the history

A workflow instance holds no variables that outlive a step. What it knows is the list of things it asked for and the answers it got:

```ts
type HistoryEntry = { path: string; request: Request; result: unknown }
```

Every entry holds the request as well as the result. Storing results alone would let a changed workflow read a recorded answer to a different question. With the request stored, [`replay`](../../packages/framework/src/core/workflow/replay.pure.ts) can notice the change ([replay](../concepts/replay.md)).

`replay(workflow, input, history)` runs a fresh generator against the history. Each yielded request must equal the recorded one at the same index, and is answered with the recorded result. When the history runs out, the workflow is at a request nobody has answered, and `replay` returns it:

| Result | Meaning |
|---|---|
| `next` | the first request with no recorded result: what the interpreter does next |
| `done` | the workflow finished; here is its output |
| `nonDeterminism` | the code yields something other than what was recorded at that step |
| `historyTooLong` | the history has more entries than the workflow now has steps |

`replay` is a pure function in the framework's pure core. The suspended generator is never stored, because JavaScript cannot serialise one. What is persisted is the input and the history ([generator purity](../concepts/generator-purity.md)).

## Ephemeral and durable

Durability is chosen per workflow, not per project.

- **Ephemeral** (the default): [`runEphemeral`](../../packages/framework/src/runtime/runEphemeral.ts) runs it in memory from start to end and stores nothing. HTTP routes and broker consumers run this way. If the body throws, the result is `WorkflowCrashed` with the history so far, so a failure can be replayed.
- **Durable** (`durability: "durable"`): every step is appended to a [`WorkflowStore`](../../packages/framework/src/runtime/workflowStore.ts). A [worker](../../packages/framework/src/runtime/worker.ts) claims runnable instances with a lease, advances them, and parks them when they wait. A different process can pick an instance up after a crash by replaying its history. The checkout and the maintenance job are durable.

The two modes differ only in where the history goes. The workflow code is the same.

## What a workflow can do besides call

The combinators in [`packages/framework/src/core/workflow`](../../packages/framework/src/core/workflow/index.pure.ts) are themselves built from requests, so they are recorded like any other step:

- `all([...])` runs sub-workflows in parallel as rounds of one `framework/All` request. Item `i` of the step at path `p` has path `p.i`, and its results come back in order, so completion order never matters on replay.
- `sleepUntil`, `sleep`, `awaitAny`, `awaitSignal` wait durably. A durable instance parks, and a timer or a signal wakes it.
- `startChild` and `awaitChild` run another workflow as its own instance. The child's id is derived from the parent's id and the step path, so a replayed step finds the same child.
- `continueAsNew` ends a run and starts a fresh one with an empty history, to keep long-lived histories bounded.
- `saga` and `withCompensation` undo earlier steps when a later one fails ([sagas](../concepts/sagas.md)).
- `Now` and `NewId` bring time and ids in as recorded requests, so a replay sees the same values.

`SleepUntil`, `AwaitAny`, `StartChild` and `ContinueAsNew` are not supported inside `all` in a durable run; the runtime answers them `Unavailable`.

## Idempotency keys

Each step gets the key `${workflowId}/${path}` from [`stepKey`](../../packages/framework/src/core/workflow/history.pure.ts). It is derived, never random, so a re-run of the same step carries the same key. Adapters forward it to external systems, and the framework uses it for its own dedup ([5. The outbox and the inbox](5-outbox-and-inbox.md)). The [planted bug](../planted-bug.md) is what happens when one adapter forgets.

## When replay runs

By default a worker holding the lease feeds each result straight into the live generator (sticky execution). It replays from the store only when it picks an instance up: after a park, a crash or a lease change. `PFB_REPLAY_EVERY_STEP=1` replays before every step, and CI runs the whole test suite both ways, so the recovery path is exercised on every commit. See [replay](../concepts/replay.md).

## Limits

- Anything the workflow does that is not a yielded request is invisible to the history. Randomness, the clock and I/O inside the body break replay; [principle 6](6-enforced-purity.md) is how the repo guards pure code.
- Replay cost grows with the history. `continueAsNew` and sticky execution are the answers, not a cure.
- Changing a workflow with instances in flight needs versioning ([replay](../concepts/replay.md#versioning)).

## In the code

- [`packages/framework/src/core/workflow/`](../../packages/framework/src/core/workflow/index.pure.ts): `defineWorkflow`, `call`, `replay`, `replayLive`, `drive`, the combinators.
- [`packages/framework/src/runtime/advance.ts`](../../packages/framework/src/runtime/advance.ts): the one engine that moves a durable instance, shared by the worker and the in-process runtime.
- [`src/modules/checkout/workflows.pure.ts`](../../src/modules/checkout/workflows.pure.ts): a durable workflow worth reading end to end.
- Next: [4. Ports and adapters](4-ports-and-adapters.md).
