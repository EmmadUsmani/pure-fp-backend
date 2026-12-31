# Why TypeScript, and the alternatives

TypeScript is not the best language for functional programming, and the repo does not pretend it is. It was chosen because three things line up, and the idea transfers to other languages. This page says why, what TypeScript costs, and what each alternative would do better or worse.

## Why it was chosen

1. **TLA-ts checks ordinary TypeScript.** [TLA-ts](https://www.tla-ts.com) translates exported TypeScript functions into TLA+ actions and model-checks them, so the models import the same `decide`, `evolve`, `replay` and `checkout` that production runs ([models](../models.md)). This is the deciding factor. Other ecosystems have model checkers (Stateright for Rust is one), but each has a different shape, and none was evaluated here. The repo's central claim, that the checked code is the shipped code, rests on this tool.
2. **Generators and discriminated unions.** A generator that yields requests and receives results gives the "suspend with a request, resume with an answer" shape of a workflow with plain syntax and `yield*` for composition ([generator purity](../concepts/generator-purity.md)). Discriminated unions with exhaustive `switch` give algebraic data types good enough to make illegal states unrepresentable ([2. Decisions are plain pure functions](../principles/2-pure-decisions.md)).
3. **Reach.** One language for domain, runtime, HTTP, tests and models. Node runs anywhere, the npm ecosystem has a client for every broker and database, and most developers can read it. The repo is a teaching repo, and a reader should not need a new toolchain.

## What TypeScript costs here

- **No purity enforcement.** Nothing checks that a function has no effects. Lint and a dependency rule stand in ([principle 6](../principles/6-enforced-purity.md)).
- **No linear or affine types.** "Capture at most once" cannot be a type. Capability tokens give "reserve before capture"; at-most-once stays with idempotency keys and the models.
- **No higher-kinded types, no do-notation.** Generic abstractions over containers are out, and generators are the sequencing syntax.
- **Types are erased.** Data from the network, a broker or a database must be validated at the edge (the repo uses Standard Schema for routes and messages and a mapper that returns a `Result` for rows), because the compiler's guarantees stop there.
- **Structural typing.** Two different records with the same shape are interchangeable unless you brand them ([`src/shared/brand.pure.ts`](../../src/shared/brand.pure.ts)).
- **Every library is Promise-based and throws.** Wrapped once at the edge ([principle 9](../principles/9-effect-is-internal.md)).

## The alternatives

Each paragraph is a sketch: what the language offers for this idiom, and what would be lost. None was built.

- **F#.** Computation expressions are do-notation built into the language, so a workflow reads cleanly and a request/answer builder is a library. Discriminated unions and pattern matching are first-class. It runs on .NET, which has a large ecosystem and good tooling; model checking real code would need a different tool.
- **Scala 3.** Strong types, union and opaque types, higher-kinded types, and mature effect libraries (Cats Effect, ZIO). The best fit if you want the type-level machinery TypeScript lacks. The JVM brings ecosystem and operational weight, and the learning curve is the steepest here.
- **OCaml 5.** Algebraic effects are nearly this repo's design as a language feature: a workflow performs an effect (the request), and a handler resumes it with the answer. That is `yield` plus an interpreter. Pattern matching and a good type system. A smaller ecosystem and hiring pool.
- **Haskell.** Purity enforced by the type system, `do`-notation, free monads and effect systems, and the home of `ST`. Maximum rigour, maximum distance from most teams, and a smaller backend ecosystem.
- **Unison.** Content-addressed code with abilities (algebraic effects) and built-in distribution. Interesting for durable workflows because code is immutable and identified by hash, which changes what versioning means. Very small ecosystem.
- **Kotlin.** Coroutines suspend and resume much as generators do, and Kotlin has sealed classes. A workflow can be a suspend function with a request channel. Purity is by convention, as in TypeScript, on a large JVM ecosystem.
- **Gleam.** A small, typed functional language for the BEAM and for JavaScript, with custom types and exhaustive matching. No generators, so a workflow would be written as explicit continuations. Young.
- **Rust.** Enums and exhaustive matching, and affine types: a value moved cannot be used again. That would let the type system say "this capture token is consumed once", which TypeScript cannot. Async is not generators, and the borrow checker makes the interpreter and the replay structures harder to write.
- **Python.** Generators transfer directly, including two-way `send`, and the whole design carries over almost line for line. Types are optional and checked by external tools, unions and `match` exist but nothing enforces exhaustiveness at runtime, and purity is convention only.
- **Go.** A good language for the engine, such as the worker, the relay and consumers. It is a weak fit for the idiom: no sum types, no exhaustive matching, no two-way generators, so describing a workflow as data and resuming it needs a lot of ceremony.

## If you were choosing for your own project

- If the team already writes TypeScript and you want a checker for the real code, the repo's choice stands.
- If you want the compiler to enforce purity and effects, choose Haskell, or Scala 3 with an effect library, and accept the learning curve.
- If you want the least friction for a team on the JVM or .NET, Kotlin or F# gives the design with less machinery, and you would rely on tests and a different model checker.
- If you only need durable, crash-safe flows and not verification, skip the functional machinery and use a durable execution engine from your language of choice ([when to use this](when-to-use.md)).

## At a glance

| Language | How a workflow suspends on a request | Sum types and exhaustive matching | What it enforces that TypeScript does not |
|---|---|---|---|
| TypeScript | generators, `yield*` | discriminated unions, `switch` | nothing about purity |
| F# | computation expressions | yes | immutability by default |
| Scala 3 | effect libraries, or a free monad | yes (enums, sealed traits) | higher-kinded types, opaque types |
| OCaml 5 | effect handlers | yes | effects as a language feature |
| Haskell | `do`-notation over a free monad or effect system | yes | purity, in the type system |
| Unison | abilities | yes | code identified by hash |
| Kotlin | coroutines | sealed classes | null safety |
| Gleam | explicit continuations | yes | exhaustive custom types |
| Rust | async or hand-rolled state machines | enums | affine types: a value moves once |
| Python | generators, `send` | partial, optional | nothing; types are optional |
| Go | goroutines and channels | no | nothing for this idiom |

## What carries over

The design does not need TypeScript. What it needs: a way to write a computation that suspends on a request and resumes on an answer (generators, coroutines, effects or continuations); sum types to model states and results; a way to run the same computation under different interpreters; and a checker or test strategy that drives it. Temporal, Restate and DBOS already provide the durable half for several languages. What changes between languages is how much the type system enforces for you, and which checker you can point at the real code.

Back to: [what functional programming costs](fp.md), [when to use this](when-to-use.md).
