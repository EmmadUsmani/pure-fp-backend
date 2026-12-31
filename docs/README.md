# Docs

One page per idea, each linking to the code that implements it. Pages are written alongside the roadmap phase that builds the code they describe (see the [README](../README.md)). Anything a page describes that is not built yet is marked planned.

## Written

| Page | What it covers |
|---|---|
| [Running the app](running.md) | Memory mode, the compose stack, process roles, and the crash-and-resume demo |
| [The TLA-ts models](models.md) | Every model: what it explores, its invariants, and the bugs it found |
| [The planted bug](planted-bug.md) | A double charge that unit and property tests miss and the checkout model catches |
| [Seeded simulation](simulation.md) | The whole system under injected faults from one seed: actors, invariants, how to reproduce a seed and what the negative controls found |
| [Same workflow, five interfaces](interfaces.md) | HTTP, WebSocket, MCP, the CLI and broker consumers as thin bindings around one workflow: decode, run, encode, and the workflow id of each |
| [Live order status over WebSocket](live.md) | The pure connection protocol, the snapshot race (the second planted bug), the hub, and where live events come from in memory and on Postgres with Kafka |
| [The workflow dashboard](dashboard.md) | A read-only page over the workflow store: instances, filters, failures, the history of one instance and what replaying it says comes next; who may use it and why payloads are hidden |
| [Code generation](codegen.md) | `pnpm generate entity`: a module folder (requests, mapper, memory and database stores, input schema, manifest) generated from a Drizzle table; what you still write by hand |
| [Brokers](brokers.md) | Kafka and RabbitMQ: who owns each topic, exchange and queue, the consumers and their inbox, retries and dead letters, and how to run the simulators |

## Principles

One page per principle in the [README](../README.md#principles), each linking to the code that implements it.

| Page | What it covers |
|---|---|
| [1. Operations return descriptions of work](principles/1-descriptions.md) | Requests as plain data, and one workflow with many interpreters |
| [2. Decisions are plain pure functions](principles/2-pure-decisions.md) | `decide` and `evolve`, optimistic concurrency, and what checks them |
| [3. Workflows are generators, and their state is their history](principles/3-workflows-and-history.md) | `replay`, ephemeral and durable workflows, the combinators and step keys |
| [4. Ports and adapters](principles/4-ports-and-adapters.md) | Request types as ports, in-memory, Postgres and fault-injecting adapters, contract tests |
| [5. The outbox is the only way events leave](principles/5-outbox-and-inbox.md) | The transactional outbox, the relay, and the inbox as a workflow id |
| [6. The build enforces purity](principles/6-enforced-purity.md) | The dependency rules and the lint rules for pure code, and what they miss |
| [7. A ladder of verification](principles/7-verification-ladder.md) | Types, example tests, property tests, simulation, models, and what each misses |
| [8. Every channel has one owner](principles/8-channel-ownership.md) | Who owns each endpoint, topic, exchange and queue, and the anti-patterns |
| [9. The runtime is an internal detail](principles/9-effect-is-internal.md) | Where Effect is used, and why no signature a user writes mentions it |

## Concepts

| Page | What it covers |
|---|---|
| [What a request is](concepts/requests.md) | Plain data that can be run, answered from history, faked or explored; `Unavailable`; idempotency |
| [Feature modules](concepts/modules.md) | `defineModule`, the memory and db drivers, and what `createBackend` wires and refuses |
| [A saga is a workflow with compensation](concepts/sagas.md) | `saga`, `withCompensation`, the rules for undos, and what a saga does not isolate |
| [Why a generator counts as pure](concepts/generator-purity.md) | A fresh iterator per call, private mutation, and the rules that keep it so |
| [How replay works](concepts/replay.md) | What it is, when it runs, and the replay rules: determinism, idempotent requests, versioning |
| [Where state lives](concepts/state.md) | Folds, versioned rows, the outbox, and what is left in a process |
| [Messages vs jobs](concepts/messages-vs-jobs.md) | Work this service owns versus messages across a boundary, and how they meet |

## Context and trade-offs

| Page | What it covers |
|---|---|
| [What functional programming buys, and what it costs](tradeoffs/fp.md) | What comes from FP versus architecture, the costs, and the theoretical limits |
| [When to use this, and when not to](tradeoffs/when-to-use.md) | Good and poor fits, compared with Express, Rails, Django and Spring Boot |
| [Why TypeScript, and the alternatives](tradeoffs/why-typescript.md) | The choice, what it costs, and ten other languages |
| [Redux Saga compared](tradeoffs/redux-saga.md) | The same description trick, without persistence or compensation |
| [A short history of the saga pattern](tradeoffs/saga-history.md) | From the 1987 paper to durable execution |
