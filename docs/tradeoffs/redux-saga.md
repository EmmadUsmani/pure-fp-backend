# Redux Saga compared

If you know [Redux Saga](https://redux-saga.js.org), the first half of this repo will look familiar. The second half is where they part, and the shared word "saga" hides the difference.

## What they share

Both use the same trick: **a generator yields descriptions of effects, and an interpreter performs them.**

```ts
// Redux Saga
function* fetchUser(action) {
  const user = yield call(Api.fetchUser, action.userId)   // call(...) returns an object describing the call
  yield put({ type: "USER_FETCHED", user })               // put(...) describes a dispatch
}

// this repo
function* getOrder(input) {
  const loaded = yield* call(LoadOrder.make({ orderId: input.orderId }))   // a request describing the load
  ...
}
```

In Redux Saga, `call`, `put`, `take`, `select`, `fork` and `race` return plain objects that the middleware interprets, and the generator is resumed with the result. The docs point out the consequence: a saga can be tested by stepping the generator and comparing each yielded object, with no store and no network. That is [principle 1](../principles/1-descriptions.md), and the same reason `drive` and `replay` exist here.

## Where they differ

| | Redux Saga | This repo |
|---|---|---|
| What an effect describes | `call(fn, ...args)` holds a **function reference** | a request holds only **data**: a type name and a payload |
| Can the description be stored? | no: it contains a function, so it cannot be serialised | yes: it is the history entry |
| Can a run be resumed after a restart? | no: the saga lives in the page's memory and dies with it | yes: replay rebuilds it from its history |
| Replay | not a feature | the core mechanism ([replay](../concepts/replay.md)) |
| Idempotency and retries | the app's problem | every request has a step key; the runtime retries and reports `Unavailable` |
| Undoing earlier steps on failure | not provided | `saga` and `withCompensation` ([sagas](../concepts/sagas.md)) |
| Time and ids | read freely inside the saga | recorded requests (`Now`, `NewId`) |
| Where it runs | a browser or Node process, next to a Redux store | workers over a database, plus short in-memory runs |
| What "saga" means | a long-running background process that reacts to actions | a workflow that compensates ([sagas](../concepts/sagas.md)) |

### The function reference

This is the difference that matters. `call(Api.fetchUser, id)` is a description, but it points at code in the running program: the function `Api.fetchUser`. To perform it you must be in that same program. To persist it, replay it tomorrow in another process, or hand it to a model checker, you would need to name the operation instead of pointing at it. That is why `CapturePayment.make(...)` is `{ type: "payments/Capture", payload: { ... } }`: a name and plain data. Any process that has a handler registered under that name can perform it, and a history of such objects is just JSON.

Redux Saga does not need that, because its job is different. Its state is a Redux store, and its effects are dispatches and API calls inside one running app.

### Two meanings of "saga"

In Redux Saga, a saga is a *process manager* in the sense popular in message-driven systems: a long-lived piece of logic that watches for events and issues commands. It has no durability and no notion of undoing what it did. In the original sense of the word, a saga is a sequence of steps, each with a compensating step ([a short history of the saga pattern](saga-history.md)). This repo uses that original sense: a saga is a workflow that registers undos and runs them when a later step fails. A durable workflow here is also long-lived and reacts to signals, so it covers the process-manager role as well, with a stored history.

## When the difference matters

- **A UI side-effect layer** that lives and dies with the page: Redux Saga is built for it, and nothing about it needs persistence.
- **A payment that must not be charged twice because a server restarted**: a function reference cannot be resumed, so the description has to be data, and the interpreter has to be able to start from a stored history.

What you can borrow from Redux Saga in either direction is the testing idea. Test a workflow by stepping it and asserting on the requests it yields. Here, `drive` and `replay` do that, and the same history can also be given to a model checker.

## Limits of the comparison

This page describes Redux Saga's core effects from its public documentation. It is not a survey of its ecosystem, and add-ons may persist or replay parts of a saga. The statement is about the effect objects the library itself yields.

Related: [why TypeScript](why-typescript.md), [generator purity](../concepts/generator-purity.md).
