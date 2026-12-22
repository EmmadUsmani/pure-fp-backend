# 6. The build enforces purity

Replay, model checking and fakes all depend on workflows being deterministic and `core/` being free of effects. TypeScript cannot express either rule, so the repo enforces them with tools that fail the build.

## What is enforced

`pnpm check` runs typecheck, lint, dependency rules, tests and the models. CI runs the same steps ([`.github/workflows/ci.yml`](../../.github/workflows/ci.yml)). The purity rules are in two files.

### `core/` imports nothing outside `core/`

[`.dependency-cruiser.cjs`](../../.dependency-cruiser.cjs) has two purity rules. `framework-core-is-pure`: a file under the framework package's `src/core/` may import only other files under it. `app-core-is-pure`: a file under the app's `core/` may import only other files under `core/` and the framework's pure entry point (`@pure-fp-backend/framework`). No library, no `app/`, no `adapters/`. `core/` also may not have import cycles (`no-circular` applies everywhere). Run it with `pnpm check:deps`.

The layering that follows: `core/` is the vocabulary (types, decisions, workflows, `replay`), `app/` is the interpreter and the services, `adapters/` implements ports. Dependencies point inward.

### Lint rules for `core/**/*.ts`

[`eslint.config.js`](../../eslint.config.js) applies these to everything under `core/` and the framework's `src/core/`. The rules live in the framework's lint preset ([`purityRules`](../../packages/framework/src/eslint.ts), exported as `@pure-fp-backend/framework/eslint`), so another project can apply them to its own core:

| Rule | Bans | Why |
|---|---|---|
| `no-restricted-syntax` | `throw`; `new Date()` and `Date()` | errors are `Result` values; the clock comes in as a `Now` request |
| `no-restricted-properties` | `Date.now`, `Math.random`, `crypto.randomUUID`, `crypto.getRandomValues`, `performance.now`, and `globalThis.crypto/fetch/process/setTimeout/...` | nondeterministic or I/O |
| `no-restricted-globals` | `fetch`, `process`, `setTimeout`, `setInterval`, `setImmediate`, `crypto`, `performance` | the same, by bare name |
| `functional/immutable-data` | mutation of objects and arrays | a pure function does not change its arguments |
| `functional/no-let` | `let` | no reassignable locals |

Two narrow exceptions are written into the config. [`packages/framework/src/core/assertNever.ts`](../../packages/framework/src/core/assertNever.ts) may `throw`, because it marks code that must be unreachable after an exhaustive `switch`. And `packages/framework/src/core/workflow/replay*.ts` may use `let`, because `replay` is a loop over a generator and a local counter is the clear way to write it ([generator purity](../concepts/generator-purity.md)).

The error message on each rule names the fix: *"core/ must be deterministic: `Date.now` reads the clock. Yield a `Now` request instead."*

### Types

`tsconfig.json` is strict, with `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`. `@typescript-eslint/switch-exhaustiveness-check` is an error, so a `switch` over a union that misses a member fails the build; `assertNever` covers the cases the compiler cannot see.

## How time, randomness and ids get in

They arrive as requests, so they are recorded and a replay sees the same values.

```ts
const generated = yield* call(NewId.make())          // placeOrder
const now = yield* durably(() => call(Now.make()))   // checkout's payment deadline
```

[`builtinHandlers`](../../packages/framework/src/runtime/builtins.ts) answers them live: `Now` reads the clock, and `NewId` derives a UUID-shaped id from the step's idempotency key, so a retried run with the same workflow id generates the same ids. The durable runtime answers `Now` from its own clock, which the simulation drives.

The rules apply to `core/` only. `app/` and `adapters/` legitimately use clocks, randomness and I/O: they are the interpreter and the edge.

## What this does not catch

The lint rules are a net, not a proof. They ban the obvious doors. They do not catch:

- A workflow reading a module-level variable that something else mutates, or a closure over mutable state. `functional/immutable-data` helps within `core/`, not across it.
- A third-party function that reads the clock. `core/` cannot import any, which is the point of the dependency rule.
- A new nondeterministic global the list has not heard of. The list is explicit, not inferred.
- Non-determinism that is not about effects at all: a workflow whose requests depend on iteration order of an object, say. The replay check catches that when it happens ([replay](../concepts/replay.md)).

TypeScript has no way to mark a function pure, so this is convention plus tooling, and the layers beneath it (replay's request comparison, the models, the simulation) are there to catch what slips through. The cost is discussed in [what functional programming costs](../tradeoffs/fp.md).

## Seeing a rule fire

Add `const t = Date.now()` to any file under `core/` and run `pnpm lint`. ESLint reports `Date.now` as restricted and prints the rule's message: *core/ must be deterministic: `Date.now` is nondeterministic or performs I/O. Yield a request instead.*

## In the code

- [`eslint.config.js`](../../eslint.config.js), [`.dependency-cruiser.cjs`](../../.dependency-cruiser.cjs), [`tsconfig.json`](../../tsconfig.json)
- [`packages/framework/src/core/result.ts`](../../packages/framework/src/core/result.ts), [`packages/framework/src/core/assertNever.ts`](../../packages/framework/src/core/assertNever.ts), [`core/brand.ts`](../../core/brand.ts)
- Next: [7. A ladder of verification](7-verification-ladder.md).
