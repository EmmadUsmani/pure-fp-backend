# What a request is

A request is a plain, serialisable object that describes one operation a workflow wants performed. It holds no function, no promise and no connection. That one restriction is what lets the same workflow be executed, replayed, faked or explored.

```ts
type Request = { readonly type: string; readonly payload: unknown }

CapturePayment.make({ orderId, authorizationId, amountCents, holds })
// { type: "payments/Capture", payload: { orderId, authorizationId, amountCents, holds } }
```

Code: [`packages/framework/src/core/workflow/request.pure.ts`](../../packages/framework/src/core/workflow/request.pure.ts).

## Declaring one

[`defineRequest<Payload, E, A>()("Type")`](../../packages/framework/src/core/workflow/request.pure.ts) declares a request type: its payload, the domain error it can fail with and the value it returns. The type name is namespaced by convention (`orders/Load`, `payments/Capture`, `framework/Now`). It returns a definition with a `type` and a `make(payload)` that builds the object.

`E` and `A` exist only in the type system, as a phantom field. At runtime a request is just `{ type, payload }`. They make [`call`](../../packages/framework/src/core/workflow/workflow.pure.ts) return `Outcome<R>`, which is `Result<E | Unavailable, A>`, so a workflow has to deal with every error a request can produce. They also let [`handler(definition, run)`](../../packages/framework/src/runtime/handler.ts) check that an adapter returns exactly those types.

## Four things can answer a request

| Answerer | How it answers | Used for |
|---|---|---|
| The interpreter | calls the request's [handler](../../packages/framework/src/runtime/handler.ts), with retries and a timeout | production, and the simulation with faulty handlers |
| A history | returns the recorded `result` for the entry at that index ([`replay`](../../packages/framework/src/core/workflow/replay.pure.ts)) | resuming after a park or a crash, debugging |
| A fake | a function from request to answer ([`drive`](../../packages/framework/src/core/workflow/drive.pure.ts)) or an in-memory adapter | example and property tests |
| A model checker | every answer the world could give, including "applied but no answer" | [`src/modules/checkout/checkout.tla.ts`](../../src/modules/checkout/checkout.tla.ts) |

The workflow's code is identical in all four. It cannot tell which one it is talking to, because all it ever sees is an `Outcome`.

## A worked example

`orders.get` yields one request. Driven by a plain function, with no database:

```ts
const { output, history } = drive(getOrder, { orderId }, () => ok({ order: undefined, version: 0 }))
// output: { ok: false, error: { tag: "OrderNotFound" } }
// history: [{ path: "0", request: { type: "orders/Load", payload: { orderId } }, result: { ok: true, ... } }]
```

The `history` is what a durable run would have stored. Feeding it back to `replay` returns `done` with the same output, and no handler runs.

## `Unavailable`: the answer can be "I don't know"

A request has three possible answers: a value, a domain error, or [`Unavailable`](../../packages/framework/src/core/workflow/request.pure.ts), which means no answer could be obtained: retries exhausted, a timeout, an adapter that crashed. The effect **may or may not have happened.** A capture that times out might have charged the card.

The runtime does not hide this. After the policy's attempts (three by default, the delay doubling from 50 ms, each attempt abandoned after 5 s: [`policy.ts`](../../packages/framework/src/runtime/policy.ts)), it hands `Unavailable` to the workflow, which decides. The checkout treats a capture with no answer as possibly charged and voids the authorization before cancelling the order ([sagas](sagas.md)).

## Why every request is idempotent

A request may be performed more than once. A worker can die after the effect and before the result is recorded, so the step runs again on resume; the runtime retries a rejection; a message can be redelivered. The effect must therefore be safe to repeat. Two mechanisms make it so:

1. **A stable key per step.** The runtime derives [`stepKey(workflowId, path)`](../../packages/framework/src/core/workflow/history.pure.ts) and passes it to every handler as `context.idempotencyKey`. A re-run of the same step carries the same key.
2. **Someone deduplicates on it.** For writes to the application's database, [`dbHandler`](../../packages/framework/src/dedup/dbHandler.ts) records the key in `processed_requests` in the same transaction and returns the stored result on a repeat. For an external provider, the adapter forwards the key and the provider deduplicates. The [planted bug](../planted-bug.md) is a handler that forgot the second half.

Domain commands add a third layer: `decide` returns no events for a command already in effect ([2. Decisions are plain pure functions](../principles/2-pure-decisions.md)).

## Kinds of request

- **Domain requests**, declared in the `requests.pure.ts` of the module they serve: `orders/Load`, `orders/Save`, `inventory/Load`, `inventory/Save`, `payments/Capture`, `payments/Refund`, `payments/VoidAuthorization`, `checkout/Start`, `checkout/Signal`, `workflows/Inspect`, and the maintenance cleanup.
- **Built-ins**, answered by the runtime itself: `framework/Now` and `framework/NewId`. They bring time and ids into a deterministic workflow as recorded answers ([6. The build enforces purity](../principles/6-enforced-purity.md)).
- **Framework requests**, which the runtime interprets rather than an adapter: `framework/All` (run items concurrently), `SleepUntil`, `AwaitAny` (wait for a signal or a deadline), `StartChild`, `ContinueAsNew` and `Patched` (a version marker; see [replay](replay.md#versioning)), in [`framework.pure.ts`](../../packages/framework/src/core/workflow/framework.pure.ts).
- **`framework/Compensate`**, the exception to "requests are data". It carries an undo thunk and is consumed by [`saga`](../../packages/framework/src/core/workflow/saga.pure.ts); it never reaches an interpreter or a history.

## Limits

- Data cannot carry behaviour, so anything a request needs must be expressible in its payload. Payloads must survive a JSON round trip: a stored history is read back from JSON, and [`deepEqual`](../../packages/framework/src/core/workflow/equal.pure.ts) treats an `undefined` property as missing for that reason.
- The request types are a closed vocabulary. Adding one means every interpreter and adapter that must answer it needs a handler. That is the expression problem ([what FP costs](../tradeoffs/fp.md#theoretical-limits)).
- Payloads in a history are stored as written unless the Postgres workflow store is given a `PayloadCodec`; [`aesGcmCodec`](../../packages/framework/src/runtime/codec.ts) encrypts them at rest. The application's own roles do not set one yet; the debugging CLI reads `PFB_PAYLOAD_KEY`.

Back to [principle 1](../principles/1-descriptions.md).
