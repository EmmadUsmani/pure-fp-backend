# 6. The build enforces purity

Replay, model checking and fakes all depend on workflows being deterministic and the pure code being free of effects. TypeScript cannot express either rule, so the repo enforces them with tools that fail the build.

## What is enforced

`pnpm check` runs typecheck, lint, dependency rules, tests and the models. CI runs the same steps ([`.github/workflows/ci.yml`](../../.github/workflows/ci.yml)). The purity rules are in two files.

Purity is marked by the file name. A file ending in `.pure.ts` is pure code, and every import carries its extension, so each import line shows whether its target is pure. The framework and the example app both mark their pure files this way. In the app a feature lives in one folder under `src/modules/`, and the suffix, not the folder, says which of its files are pure.

### A `.pure.ts` file imports only `.pure.ts` files

[`.dependency-cruiser.cjs`](../../.dependency-cruiser.cjs) has one purity rule, `pure-files-import-only-pure-files`: a `.pure.ts` file may import only other `.pure.ts` files, the framework's pure entry point (`@pure-fp-backend/framework`) among them. No library and no Node built-in. Pure code also may not have import cycles (`no-circular` applies everywhere). Run it with `pnpm check:deps`.

The same file keeps the modules apart. A module imports another only through its `index.ts` or `index.pure.ts`, nothing depends on `checkout`, and neither modules nor `src/shared/` import `src/app/`, the composition root. Test helpers (`*.fixtures.ts`) are exempt from these, and only tests, helpers and models may import them.

The layering that follows: the pure code is the vocabulary (types, decisions, workflows, `replay`), each module's other files implement its ports and entry points, and `src/app/` wires them into services. Dependencies point inward.

### Lint rules for pure code

[`eslint.config.js`](../../eslint.config.js) applies these to every `.pure.ts` file. The rules live in the framework's lint preset ([`purityRules`](../../packages/framework/src/eslint.ts), exported as `@pure-fp-backend/framework/eslint`), which covers `**/*.pure.ts` by default, so another project can apply them to its own code:

| Rule | Bans | Why |
|---|---|---|
| `no-restricted-syntax` | `throw`; `new Date()` and `Date()` | errors are `Result` values; the clock comes in as a `Now` request |
| `no-restricted-properties` | `Date.now`, `Math.random`, `crypto.randomUUID`, `crypto.getRandomValues`, `performance.now`, and `globalThis.crypto/fetch/process/setTimeout/...` | nondeterministic or I/O |
| `no-restricted-globals` | `fetch`, `process`, `setTimeout`, `setInterval`, `setImmediate`, `crypto`, `performance` | the same, by bare name |
| `functional/immutable-data` | mutation of objects and arrays | a pure function does not change its arguments |
| `functional/no-let` | `let` | no reassignable locals |

Two narrow exceptions are written into the config. [`packages/framework/src/core/assertNever.pure.ts`](../../packages/framework/src/core/assertNever.pure.ts) may `throw`, because it marks code that must be unreachable after an exhaustive `switch`. And `packages/framework/src/core/workflow/replay*.pure.ts` may use `let`, because `replay` is a loop over a generator and a local counter is the clear way to write it ([generator purity](../concepts/generator-purity.md)).

The error message on each rule names the fix: *"Pure code must be deterministic: `new Date()` reads the clock. Yield a `Now` request instead."*

### Workflows and requests are defined in pure files

The rules above only see files that carry the suffix, so a forgotten suffix would let a workflow skip them. The preset has one rule of its own for that, `pure-fp-backend/define-in-pure-files`: calling `defineWorkflow` or `defineRequest` in a file that does not end in `.pure.ts` is an error. Tests (`*.test.ts`) and test helpers (`*.fixtures.ts`) are exempt, because they define throwaway workflows inline. Turn it on with `defineInPureFiles({ files })`. It matches the two names, so a renamed import gets past it. The repo applies it everywhere but `examples/` (generated code, until codegen emits `.pure.ts` files) and models.

### Types

`tsconfig.json` is strict, with `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`. `@typescript-eslint/switch-exhaustiveness-check` is an error, so a `switch` over a union that misses a member fails the build; `assertNever` covers the cases the compiler cannot see.

## How time, randomness and ids get in

They arrive as requests, so they are recorded and a replay sees the same values.

```ts
const generated = yield* call(NewId.make())          // placeOrder
const now = yield* durably(() => call(Now.make()))   // checkout's payment deadline
```

[`builtinHandlers`](../../packages/framework/src/runtime/builtins.ts) answers them live: `Now` reads the clock, and `NewId` derives a UUID-shaped id from the step's idempotency key, so a retried run with the same workflow id generates the same ids. The durable runtime answers `Now` from its own clock, which the simulation drives.

The rules apply to pure code only. Every other file legitimately uses clocks, randomness and I/O: they are the adapters and the edge.

## What this does not catch

The lint rules are a net, not a proof. They ban the obvious doors. They do not catch:

- A workflow reading a module-level variable that something else mutates, or a closure over mutable state. `functional/immutable-data` helps within pure code, not across it.
- A third-party function that reads the clock. Pure code cannot import any, which is the point of the dependency rule.
- A new nondeterministic global the list has not heard of. The list is explicit, not inferred.
- Non-determinism that is not about effects at all: a workflow whose requests depend on iteration order of an object, say. The replay check catches that when it happens ([replay](../concepts/replay.md)).

TypeScript has no way to mark a function pure, so this is convention plus tooling, and the layers beneath it (replay's request comparison, the models, the simulation) are there to catch what slips through. The cost is discussed in [what functional programming costs](../tradeoffs/fp.md).

## Seeing a rule fire

Add `const t = Date.now()` to any `.pure.ts` file and run `pnpm lint`. ESLint reports `Date.now` as restricted and prints the rule's message: *Pure code must be deterministic: `Date.now` is nondeterministic or performs I/O. Yield a request instead.*

## In the code

- [`eslint.config.js`](../../eslint.config.js), [`.dependency-cruiser.cjs`](../../.dependency-cruiser.cjs), [`tsconfig.json`](../../tsconfig.json)
- [`packages/framework/src/core/result.pure.ts`](../../packages/framework/src/core/result.pure.ts), [`packages/framework/src/core/assertNever.pure.ts`](../../packages/framework/src/core/assertNever.pure.ts), [`src/shared/brand.pure.ts`](../../src/shared/brand.pure.ts)
- Next: [7. A ladder of verification](7-verification-ladder.md).
