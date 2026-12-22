# Docs

One page per idea, each linking to the code that implements it. Pages are written alongside the roadmap phase that builds the code they describe (see the [README](../README.md)).

## Written

| Page | What it covers |
|---|---|
| [Running the app](running.md) | Memory mode, the compose stack, process roles, and the crash-and-resume demo |
| [The TLA-ts models](models.md) | Every model: what it explores, its invariants, and the bugs it found |
| [The planted bug](planted-bug.md) | A double charge that unit and property tests miss and the checkout model catches |
| [Seeded simulation](simulation.md) | The whole system under injected faults from one seed: actors, invariants, how to reproduce a seed and what the negative controls found |
| [Brokers](brokers.md) | Kafka and RabbitMQ: who owns each topic, exchange and queue, the consumers and their inbox, retries and dead letters, and how to run the simulators |

## Principles

| Page | Status |
|---|---|
| 1. Operations return descriptions of work | planned |
| 2. Decisions are plain pure functions | planned |
| 3. Workflows are generators, and their state is their history | planned |
| 4. Ports and adapters | planned |
| 5. The outbox and the inbox | planned |
| 6. The build enforces purity | planned |
| 7. The ladder of verification | planned |
| 8. Every channel has one owner | planned |

## Concepts

| Page | Status |
|---|---|
| What a request object is: plain data that can be run, answered from history, faked or explored by a model checker | planned |
| A saga is a workflow with compensation | planned |
| Why a generator counts as pure | planned |
| How replay works, when it runs, and the replay rules (determinism, idempotent requests, versioning) | planned |
| Where state lives: folds, references with pure transitions, ports to external stores | planned |
| Messages vs jobs, and the ownership rule | planned |

## Context and trade-offs

| Page | Status |
|---|---|
| What functional programming buys us, and what it costs | planned |
| When to use this, and when not to (compared with Express, Rails, Django and Spring Boot) | planned |
| Why TypeScript, and the alternatives | planned |
| Redux Saga compared: the same description trick, without persistence or compensation | planned |
| A short history of the saga pattern (optional) | planned |
