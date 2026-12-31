# How replay works, when it runs, and its rules

Replay is how a workflow gets its place back. The runtime stores a workflow's input and its history, and nothing else about where it is. To continue an instance, it runs a fresh copy of the workflow's code against that history until the code reaches a request nobody has answered.

## How it works

[`replay(workflow, input, history)`](../../packages/framework/src/core/workflow/replay.pure.ts) creates a fresh generator ([generator purity](generator-purity.md)) and steps it:

1. Run to the first yielded request.
2. If the history has an entry at this index, the yielded request must equal the recorded `request` ([`deepEqual`](../../packages/framework/src/core/workflow/equal.pure.ts)). Feed the recorded `result` to the generator, move to the next index, repeat.
3. If the history has no entry at this index, return `next`: this is the request to carry out now.
4. If the generator finishes, return `done` with its output.

Two things can go wrong, and `replay` reports them instead of guessing:

- `nonDeterminism`: the code now yields a different request than the history recorded at that index. The result names the step, the recorded request and the yielded one.
- `historyTooLong`: the workflow finished but the history has more entries.

Each history entry stores the request as well as the result, so a changed workflow is detected rather than silently fed an answer meant for a different question. Results are stored as JSON, so a replay reads back what was written: `undefined` fields vanish and `-0` becomes `0`. The live path rounds results through JSON for the same reason ([`advance.ts`](../../packages/framework/src/runtime/advance.ts) `asStored`).

Parallel work is one history step. `all([...])` yields a single `framework/All` request holding the pending request of each unfinished branch, and its result is a list aligned by index, so which branch finished first never matters. Item `i` of the step at path `p` gets the path `p.i`, which feeds its idempotency key.

## Who uses it

Replay is one pure function with several users:

| User | What it does with replay |
|---|---|
| The worker | resumes an instance from its stored history ([`advance.ts`](../../packages/framework/src/runtime/advance.ts) `open`) |
| The model checker | calls `replay` as a state transition, to check the real workflow against every answer ([`src/modules/checkout/checkout.tla.ts`](../../src/modules/checkout/checkout.tla.ts)) |
| Tests | given a history, assert the next request ([`packages/framework/src/core/workflow/replay.test.ts`](../../packages/framework/src/core/workflow/replay.test.ts)) |
| The debugging CLI | rebuilds where a stored instance stands, and asks "what if?" ([`src/app/cli/`](../../src/app/cli/main.ts)) |
| The simulation | checks after every step that every stored history still replays ([`invariants.ts`](../../src/app/testkit/simulation/invariants.ts)) |

## When it runs

**By default, replay runs only when an instance is picked up, not on every step.** Replaying a long history for each step would cost more and more as it grows. So a worker that holds an instance's lease replays once when it opens the instance ([`replayLive`](../../packages/framework/src/core/workflow/replayLive.pure.ts)), then keeps the live generator and feeds each recorded result straight into it (`feedLive`). This is *sticky execution*.

The instance is replayed again when it is picked up after:

- **a park.** A workflow waiting for a payment signal, a timer or a child has no process. When the signal arrives or the wake time passes, a worker claims it and replays. The checkout waits up to 30 minutes for `payment.authorized`, so every checkout is replayed at least once;
- **a crash.** A worker that dies leaves its lease to run out; another worker claims the instance and replays;
- **a lease change.** A worker whose lease was lost stops writing; the new holder replays;
- **a deploy.** A new process is a new worker with nothing in memory;
- **debugging.** `workflow:inspect` and `workflow:replay --until` / `--what-if` replay a stored instance without running it.

Both paths record the same history. To make sure the recovery path does not rot, `PFB_REPLAY_EVERY_STEP=1` makes the runtime replay before every step. CI runs the whole test suite in that mode as well as the default ([`.github/workflows/ci.yml`](../../.github/workflows/ci.yml)).

Replay cost still grows with history length. `continueAsNew` ends a run and starts a fresh one under the same id with an empty history and a new input, which keeps a long-lived workflow's history bounded.

## The replay rules

### Determinism

The same input and the same results must give the same requests. Do not read the clock, randomness, ids or the environment in a workflow; ask for them with `Now` and `NewId`, which are recorded. The lint rules cover `.pure.ts` files ([principle 6](../principles/6-enforced-purity.md)).

When the code and the history disagree, the runtime does not guess. The instance is marked failed with `non-determinism at step N: history recorded X, workflow yielded Y` and is not advanced again, so a bad deploy is loud rather than quietly corrupting a run ([`advance.ts`](../../packages/framework/src/runtime/advance.ts), `failure`). An instance whose workflow name or version the process does not have is left alone by a worker, so a process that does have it can claim it.

### Idempotent requests

Replay and crash recovery both run a step again whose effect may already have happened. A request must be safe to repeat, and its step key `${workflowId}/${path}` is the same on every repeat ([requests](requests.md#why-every-request-is-idempotent)). The key includes the run: after `continueAsNew` the keys of the next run are scoped to it, so they never reuse a key from the previous run.

### Versioning

The workflow code is the schema of its histories: change what a workflow yields, and old histories no longer match. The tools, from safest to smallest:

- **Record the request.** Each entry holds the request, so a change is detected as `nonDeterminism` rather than answered wrongly.
- **Pin and drain.** A workflow has a `version` (default 1, [`defineWorkflow`](../../packages/framework/src/core/workflow/workflow.pure.ts)) and every instance stores the version it started with. A process registers several versions of one name side by side ([`registry.ts`](../../packages/framework/src/runtime/registry.ts)): in-flight instances finish on the code they started with, new runs and new children start on the highest version, and `continueAsNew` moves a long-lived instance to the latest at its next run. Deploy the new version next to the old one, let the old drain, then remove it.
- **`patched(id)`.** For a small change to a workflow with instances in flight, a marker lets old and new coexist in one version:

  ```ts
  if (yield* patched("fraud-check")) { /* new code */ } else { /* old code */ }
  ```

  A new execution records the marker and takes the new branch. A history that predates the marker answers `false` without consuming an entry, so old instances keep the old branch. Removing a patch takes two deploys: first drop the `else` once every old instance has finished, and later drop the call once every instance that recorded the marker has finished ([`lifecycle.pure.ts`](../../packages/framework/src/core/workflow/lifecycle.pure.ts)). It has stated limits, for example an instance paused exactly at the patch point takes the new branch.
- **A replay corpus in CI.** [`replayCorpus(workflows, entries)`](../../packages/framework/src/testing/replayCorpus.ts) replays recorded histories against the code about to be deployed and fails on any `nonDeterminism`, on a history longer than the workflow, on an unregistered workflow or version, and on a body that throws. The example app replays every `src/modules/checkout/*.history.json` through its registered workflows ([`replayCorpus.test.ts`](../../src/app/replayCorpus.test.ts)) and fails when a fixture does not say which workflow it came from. Today the corpus is the model counterexamples turned into fixtures; an entry is a recorded history with the workflow, version and input it came from. The replay-every-step CI run and the CLI to replay a real instance by hand are the other safety nets.

## Limits

- Replay notices a change only through the requests the code yields. A change to how the code uses a result, which still yields the same requests, goes undetected and in-flight instances take the new logic from that point.
- Determinism is checked at replay time, not at compile time. A workflow with a hidden nondeterminism can run for a long time before a resume exposes it, which is why the replay-every-step mode exists.

Back to [principle 3](../principles/3-workflows-and-history.md).
