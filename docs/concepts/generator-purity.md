# Why a generator counts as pure

A generator object is mutable. Each `next()` call changes what the next `next()` returns. That looks like the opposite of purity. This page explains why a workflow written as a generator is still pure in the sense the repo needs, and the rules that keep it so.

## Calling a generator function runs nothing

```ts
const iterator = checkout.body({ orderId })   // no code of the body has run yet
```

Calling a generator function executes none of its body. It returns a fresh iterator positioned before the first line. Two calls with the same input return two independent, equivalent iterators. So `workflow.body(input)` is a pure expression: it has no effect and the same input gives an equivalent value.

## The mutation is private

The iterator changes when you call `next(result)`, but that change is confined to the iterator and to whoever holds it. Nothing outside observes it, as long as each iterator has exactly one driver. Haskell has the same pattern in `ST` and `runST`: a computation may use mutable references internally, and `runST` guarantees the mutation cannot escape, so from outside the whole thing is a pure function. A generator driven by one loop is the same shape.

Look at [`replay`](../../packages/framework/src/core/workflow/replay.pure.ts). It creates a fresh generator, steps it against the recorded history, and returns a plain value (`next`, `done`, `nonDeterminism` or `historyTooLong`). It does not modify the history. It shares no generator with any other call. From outside it is a pure function:

```ts
replay(workflow, input, history): Replayed<O>
```

## Where the purity actually is

The purity of a workflow is not in the iterator object. It is in the **mapping**

```
(input, results so far)  ->  next request
```

For a given input and a given list of results, the workflow always asks for the same next request or finishes with the same output. `replay` exposes that mapping directly. Everything the repo does with a workflow depends on it: resuming from a stored history, model checking (a model calls `replay` as a state transition), history-based tests (given this history, the next request is X) and the debugging CLI (what does the code ask for after step 4?).

A workflow can be a generator and satisfy this, because the generator is only the way the mapping is written down.

## What is persisted

A suspended generator cannot be saved. JavaScript has no way to serialise a paused function's stack. So nothing in the repo tries. What is stored is the **input** and the **history** ([3. Workflows are generators, and their state is their history](../principles/3-workflows-and-history.md)). To "resume" an instance, `replay` runs a fresh generator through the history until it reaches the first unanswered request. That is the entire recovery mechanism.

The one place a live generator is kept is an optimisation. [`replayLive`](../../packages/framework/src/core/workflow/replayLive.pure.ts) returns the generator it ran, and `feedLive` answers its pending request, so a worker holding an instance's lease can continue without replaying every step (sticky execution, see [replay](replay.md)). That generator belongs to the worker's advance of that one instance; it is thrown away when the lease is lost or the advance ends. The results fed to it are first round-tripped through JSON, so the live path sees exactly what a replay would read back from storage.

## The rules

1. **Never share a live iterator.** One driver per iterator. Two loops calling `next` on the same generator would make the mapping depend on interleaving. `replay` and the runtime each create their own.
2. **Keep the body deterministic.** The only inputs are the workflow's `input` and the results it receives. No clock, randomness, ids, environment, network or module-level state. Time and ids arrive as `Now` and `NewId` requests; [principle 6](../principles/6-enforced-purity.md) enforces this for `.pure.ts` files and the app's `core/`.
3. **Local variables are fine.** A `let` inside the body is part of the private iterator state and cannot be observed from outside. The purity lint rule `functional/no-let` is stricter than purity requires: it keeps the code in a declarative style, and it is switched off only in `replay*.pure.ts`, where a counter over a generator is the clear way to write the loop.
4. **Do not hold a reference across a yield that a replay would not rebuild.** Everything the workflow knows after a yield must be a function of the input and the results so far. Closures over mutable state outside the body break this silently.
5. **Do not leak the iterator.** Do not return it, store it in a field or pass it to code that might call `next` concurrently.
6. **Yield only data.** A yielded request must be plain data. The undo thunk of `Compensate` is the single exception, and it is consumed by `saga` before it reaches the history ([sagas](sagas.md)).

## Why not an algebraic effect or a monad?

Generators give the same shape, "suspend with a request, resume with an answer", in plain TypeScript with `yield*` for composition. It is the same idea as a free monad interpreted by a handler, or an OCaml 5 effect with a handler, written in the idiom the language already has ([why TypeScript](../tradeoffs/why-typescript.md)). The price is that TypeScript cannot enforce the rules above.

## Limits

- Purity here is "no observable effects outside the iterator", maintained by convention and lint, not proved. A workflow that reads a mutable global breaks replay, and the check that notices is `nonDeterminism` ([replay](replay.md#the-replay-rules)).
- `replay` costs time proportional to the history. It is cheap per step but not free.

## In the code

- [`packages/framework/src/core/workflow/replay.pure.ts`](../../packages/framework/src/core/workflow/replay.pure.ts), [`replayLive.pure.ts`](../../packages/framework/src/core/workflow/replayLive.pure.ts), [`drive.pure.ts`](../../packages/framework/src/core/workflow/drive.pure.ts)
- [`packages/framework/src/runtime/advance.ts`](../../packages/framework/src/runtime/advance.ts): where the sticky path and the replay path both feed a generator.
- Tests: [`packages/framework/src/core/workflow/replay.test.ts`](../../packages/framework/src/core/workflow/replay.test.ts), [`replayLive.test.ts`](../../packages/framework/src/core/workflow/replayLive.test.ts)
