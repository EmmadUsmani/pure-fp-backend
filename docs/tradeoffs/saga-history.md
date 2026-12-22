# A short history of the saga pattern

The word "saga" has meant a few related things over almost forty years. Knowing which one a source means clears up a lot of confusion, including the difference from [Redux Saga](redux-saga.md). This page gives the thread, with dates only where a source confirms them (listed at the end).

## 1987: long-lived transactions

Hector Garcia-Molina and Kenneth Salem introduced the term in "Sagas", at the ACM SIGMOD conference in 1987 (it was also a Princeton technical report earlier that year, and was reprinted in SIGMOD Record in December). Their problem was the *long-lived transaction*: one that holds database resources for a long time and delays shorter ones. Their proposal was to split it into a sequence of transactions that may interleave with other work. The database ensures that either all of them finish, or **compensating transactions** undo the ones that did. That is the pattern this repo calls a saga: steps, each with an undo, with no isolation across the whole.

## 2000s: service orchestration and process managers

When enterprises started stitching services together, the same problem came back at a new scale.

- **BPEL.** The WS-BPEL 2.0 specification, an OASIS standard dated April 2007, gave business processes *compensation handlers*: a scope that completed can later be compensated by running its handler. This is the saga idea in an XML process language.
- **Hohpe's coffee shop.** Gregor Hohpe's essay "Starbucks Does Not Use Two-Phase Commit" (a blog post in November 2004, then an IEEE Software column in 2005) argued that real-world, loosely coupled systems cope with failure by compensating and retrying rather than by distributed transactions.
- **Helland.** Pat Helland's "Life beyond Distributed Transactions: an Apostate's Opinion" (CIDR, January 2007) made the case for large-scale applications to avoid distributed transactions and build around entities and activities that tolerate uncertainty.

## "Saga" as a process manager

Message-driven frameworks, such as NServiceBus, used "saga" for a different thing: a long-running, stateful message handler that coordinates a business process, modelled as a message-driven state machine whose state is loaded when a related message arrives. The community around another such library, Rebus, notes that the term is borrowed from the 1987 paper, is not fully faithful to it, and corresponds closely to the *process manager* pattern in Hohpe's enterprise integration patterns. Redux Saga's usage is closest to this meaning. The process-manager sense has coordination and state; it does not require compensation.

## 2012 to 2016: workflow engines

Hosted and open-source engines began to run the coordination for you.

- Amazon announced the Simple Workflow Service in February 2012.
- Netflix open-sourced Conductor in December 2016, after about a year of internal use. Workflows were defined in JSON and tasks ran as microservices.
- AWS announced Step Functions at re:Invent on December 1, 2016. Workflows are state machines in JSON.
- Uber open-sourced Cadence in 2017. Temporal is a fork of Cadence led by Cadence's original founders.

These engines kept the state of each workflow durably and let code (or configuration) say what to do next. They differed in whether a workflow was a declarative graph or code.

## The microservices revival

When teams split monoliths into services, a database transaction no longer covered a business operation, and the saga came back.

- Caitie McCaffrey spoke on applying the saga pattern in 2015 and presented "Distributed Sagas: A Protocol for Coordinating Microservices" in 2017.
- Chris Richardson's *Microservices Patterns* (Manning, November 2018) has a chapter on managing transactions with sagas, and distinguishes **choreography**, where services react to each other's events, from **orchestration**, where a coordinator tells each service what to do.

This repo is orchestration: a workflow is the coordinator, and each step is a request.

## Durable execution

The most recent step turns the coordinator into ordinary code. Instead of a graph or a state machine, you write a function. The engine records each step's result and, after a crash or a wait, runs the function again and feeds it the recorded results so it resumes where it left off. Temporal, Restate, DBOS and Inngest are engines in this family. DBOS launched its open-source library in 2024. The mechanism is replay ([how replay works](../concepts/replay.md)), and this repo implements the same idea itself, with a pure `replay` that a model checker can also run.

## Where this repo fits

- It uses the original meaning: steps with compensation ([sagas](../concepts/sagas.md)).
- It is orchestrated, with workflow-as-code and a stored history, in the durable-execution style.
- Its emphasis is verification: the workflow is data-in, data-out, so a model checker and a simulator can run the same code that production runs ([principle 7](../principles/7-verification-ladder.md)).

## Sources

- Garcia-Molina and Salem, "Sagas", SIGMOD 1987: [bibliographic entry](https://bibtex.github.io/SIGMOD-1987-Garcia-MolinaS.html), [Princeton technical report](https://www.cs.princeton.edu/research/techreps/598).
- [WS-BPEL 2.0, OASIS standard](https://docs.oasis-open.org/wsbpel/2.0/wsbpel-v2.0.html).
- Hohpe, [Starbucks Does Not Use Two-Phase Commit](https://enterpriseintegrationpatterns.com/ramblings/18_starbucks.html).
- Helland, [Life beyond Distributed Transactions](https://ics.uci.edu/~cs223/papers/cidr07p15) (CIDR 2007).
- NServiceBus, [sagas](https://docs.particular.net/nservicebus/sagas/); Rebus, [Coordinating stuff that happens over time](https://www.github.com/rebus-org/Rebus/wiki/Coordinating-stuff-that-happens-over-time).
- AWS, [Simple Workflow Service announcement](https://aws.amazon.com/about-aws/whats-new/2012/02/21/aws-announces-swf/) and [Step Functions announcement](https://aws.amazon.com/about-aws/whats-new/2016/12/introducing-aws-step-functions).
- InfoQ, [Netflix Conductor](https://www.infoq.com/news/2016/12/netflix-conductor).
- Uber, [Cadence](https://www.uber.com/blog/open-source-orchestration-tool-cadence-overview); Temporal, [Temporal vs. Cadence](https://temporal.io/temporal-versus/cadence).
- McCaffrey, [Distributed Sagas](https://speakerdeck.com/caitiem20/distributed-sagas-a-protocol-for-coordinating-microservices).
- Richardson, [Microservices Patterns](https://microservices.io/book).
- [DBOS](https://en.wikipedia.org/wiki/DBOS).
