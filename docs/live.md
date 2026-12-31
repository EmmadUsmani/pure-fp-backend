# Live order status over WebSocket

A client opens one WebSocket to `GET /orders/live`, subscribes to orders by id, gets each order's current state, and then every change as it happens. It can also cancel an order over the same socket. The connection is a pure state machine, the fan-out is a `PubSub` per order, and the one hard part, handing out a snapshot without losing or repeating a change, is the repo's second planted bug: the snapshot race, found by a TLA-ts model of the real protocol.

## Messages

JSON text frames, one message each.

Client to server:

| Message | Meaning |
| --- | --- |
| `{ "type": "subscribe", "orderId": "…" }` | Follow the order: send its snapshot, then its changes. Repeating it does nothing. |
| `{ "type": "unsubscribe", "orderId": "…" }` | Stop following the order. |
| `{ "type": "cancel", "orderId": "…", "reason": "customer" }` | Cancel the order with the `orders.cancel` workflow, the one `POST /orders/:id/cancel` runs. The reasons are the domain's: `customer`, `outOfStock`, `paymentFailed`, `paymentTimeout`. |

Server to client:

| Message | Meaning |
| --- | --- |
| `{ "type": "snapshot", "orderId", "order", "version" }` | The order as stored at `version`. Always the first message for an order. |
| `{ "type": "event", "orderId", "event", "version" }` | An event of the order and the version the order had once it was applied. After a snapshot at version `n`, the events of that order are `n + 1`, `n + 2`, and so on: none missing, none twice, in order. |
| `{ "type": "error", "code", "message", "orderId"? }` | A frame that does not parse (`InvalidMessage`), an order that cannot be loaded or a cancel that is refused. `code` is the tag of the failure: `OrderNotFound`, `InvalidTransition`, `Unavailable` and so on. |

A cancel that works sends no reply of its own: the `OrderCancelled` event is the confirmation, and it reaches every socket subscribed to the order, including the one that asked. A client that wants to see it subscribes first.

The version is the order's stored `version`, the optimistic-concurrency counter that every saved change bumps by one, so a snapshot and an event speak about the same counter and can be compared.

## The protocol is a pure machine

`src/modules/live/connection.pure.ts` holds no I/O. A connection is a value, `Conn`: for each order it follows, the version of the last message sent for it (`lastSeenVersion`, undefined until the snapshot is out) and the events that arrived before the snapshot (`pending`). Three transitions take the connection and an input and return the next connection with a list of outputs:

- `onClientMessage(conn, message)` for a subscribe, an unsubscribe or a cancel,
- `onSnapshot(conn, orderId, order, version)` when the shell has loaded a snapshot,
- `onOrderEvent(conn, orderId, event, version)` when the order's topic delivers an event.

An output is either a message to send or a command for the shell: `subscribeTopic`, `unsubscribeTopic`, `loadSnapshot` or `runCancel`. Two small transitions report failures the shell met (`onSnapshotFailed`, `onCommandFailed`), and `onInvalidFrame` answers a frame that is not a message.

The shell, the rest of `src/modules/live/` (`hub.ts` and `session.ts`), runs the commands and feeds their results back in as inputs. Inbound frames and topic events go through one `Stream.mapAccum` per connection, so the protocol sees them one at a time, in order.

## The snapshot race

A client that subscribes needs two things: the order as it is now, and every change from then on. The shell can get the first by reading the order and the second by joining the order's topic. The order in which it does them is the whole problem.

**Snapshot first, then the topic (the bug).** Read the order at version 1. The order changes to version 2 and an event is published; nobody is on the topic yet, so the event goes nowhere. Join the topic. The order changes to version 3 and the connection gets that event. The client now holds version 1, then version 3. It never saw version 2, and nothing tells it that it missed one. Every test that waits for a snapshot and then an event passes, because the change has to land in the gap between two steps that each take a moment.

**Topic first, then the snapshot (the fix).** Join the topic, then read the order. Now a change made at any time is in the snapshot, in the topic, or both. The cost is that the connection can receive an event it will also find inside the snapshot, and an event can arrive before the snapshot does. The protocol takes care of both:

- Until the snapshot is out, events are buffered, not sent.
- When the snapshot arrives it is sent first, then the buffered events whose version is greater than the snapshot's, in version order and each version once. The rest are inside the snapshot already and are dropped.
- From then on an event is forwarded only if its version is greater than the last one sent. That drops repeats and anything late, so an at-least-once source, such as Kafka, is fine.

So the whole fix is two lines in `onClientMessage`: `subscribeTopic` comes before `loadSnapshot`.

The shell keeps the order, too: it runs a connection's commands one after the other, and `subscribeTopic` returns only once the subscription exists. A snapshot or event that an earlier subscription to the same order was still delivering when the client unsubscribed and subscribed again is dropped by comparing a per-subscription epoch (`src/modules/live/session.ts`), so it cannot slip a snapshot read before the new subscription into the new one.

## The model

`src/modules/live/snapshotRace.tla.ts` drives the real `onClientMessage`, `onOrderEvent` and `onSnapshot` against an order that goes through four real events (`OrderPlaced`, `OrderReserved`, `OrderPaid`, `OrderShipped`, versions 1 to 4). The model plays the shell around the protocol:

- `subscribe()`: the client subscribes; the commands the protocol returns wait in the shell's queue.
- `runCommand()`: the shell runs the oldest command. `subscribeTopic` puts the connection on the topic, and from then on every published event is queued for it. `loadSnapshot` reads the order as it is at that moment and holds the result.
- `update()`: the order changes: its version goes up and the event is published to the topic, which only queues it if the connection is already on it.
- `deliverEvent()` and `deliverSnapshot()`: the topic hands the connection its oldest queued event, and the shell hands it the snapshot it loaded. They interleave with `update()` and `runCommand()` in every possible order.

Invariants, true in every reachable state:

- `snapshotIsTheOrderAtItsVersion`: the first thing the client receives is a snapshot, and it is exactly the order as it was at its version.
- `eventsFollowTheSnapshotWithoutGaps`: after the snapshot at version `n`, the events the client received are versions `n + 1`, `n + 2`, … one by one, each the real event of that version.
- `viewIsAPrefixOfTheHistory`: the snapshot with its events applied by the real `evolve` equals the order at some version that has existed, never ahead of the store.

`viewCatchesUp` is the liveness property: once the order has stopped changing, the client's view is the current order. Every action is fair. As a check on the property itself, removing the fairness of `deliverSnapshot` makes it fail.

The model has 108 distinct states and checks in under a second:

```sh
npx tla src/modules/live/snapshotRace.tla.ts -noGenerateSpecTE
```

### What the model found: the planted bug

`src/modules/live/snapshot-race.patch` swaps the two commands of a subscribe, so the snapshot is loaded before the topic is joined. It type-checks and passes lint. The protocol's other tests, the property tests among them, pass. What fails in `pnpm test` (18 tests) is the two that assert the order of the commands, in `connection.test.ts` and `session.test.ts`, and the tests that subscribe over a real socket: the hub skips a `loadSnapshot` for an order it has not joined yet, so in the real shell the swapped order sends no snapshot at all. The model leaves that guard out, and shows what a shell without it does: it loses a version.

```sh
git apply src/modules/live/snapshot-race.patch
npx tla src/modules/live/snapshotRace.tla.ts -noGenerateSpecTE
git apply -R src/modules/live/snapshot-race.patch
```

The model fails at once: 79 distinct states, a counterexample of seven steps.

```
Error: Invariant eventsFollowTheSnapshotWithoutGaps is violated.
```

The steps, in order:

```
State 2: subscribe()        commands = <<loadSnapshot, subscribeTopic>>
State 3: runCommand()       the shell loads the snapshot: the order at version 1
State 4: update()           version 2; nobody is on the topic, so the event is published to no one
State 5: runCommand()       the shell joins the topic
State 6: update()           version 3; the event is queued for the connection
State 7: deliverEvent()     the connection has no snapshot yet: it buffers version 3
State 8: deliverSnapshot()  the snapshot is version 1, so version 3 is newer and is sent
```

The client's received messages in the last state are the snapshot at version 1 and then the event at version 3. Version 2 was lost. With the topic joined first (the committed order), the model passes.

## The shell

`createLiveHub({ events, loadOrder, runCancel })` in `src/modules/live/hub.ts`:

- One `PubSub` per order that somebody follows, in an `RcMap` keyed by order id: made at the first subscriber, shut down when the last one leaves.
- A scope per connection, and a child scope per subscription holding its topic reference and its `PubSub` subscription. Closing the connection, which happens when the socket closes or fails, closes every subscription, and the topics nobody else uses go with them.
- `loadSnapshot` runs the `orders.snapshot` workflow (`src/modules/live/workflows.pure.ts`): the same `orders/Load` request `getOrder` uses, but it also returns the version, which the snapshot needs. `runCancel` runs `cancelOrder`. Both go through `runEphemeral` on the same handlers as the HTTP routes (`liveOperations(runtime)` in `src/app/liveOperations.ts` builds the two functions), so a cancel over the socket and one over HTTP take the same path and give the same result.
- Events reach the topics one at a time, in the order the source reports them.

A topic is unbounded: a client that reads more slowly than its order changes costs memory until it catches up or disconnects. Orders change a handful of times in their life, so there is no limit; a deployment with chattier aggregates would bound it and drop the connection instead.

### Where events come from

Events come in through a port, `OrderEventSource`: `listen(onEvent)` calls `onEvent` with `{ orderId, event, version }` for every change from now on. Events of one order arrive in version order; repeats are fine.

`src/modules/live/memory.ts` is an in-process source. `observe(handlers)` wraps the order store's `orders/Save` handler so that every accepted save is published with the version the save returned, which is why the in-memory application and the tests get exact versions. A decision emits at most one event, so one saved change is one event at one version.

The in-memory application is wired this way by `memoryBackend`: it wraps the handlers every role shares with `observe`, so a save made by the worker's checkout reaches the socket as well as one made by an HTTP request.

On Postgres the events come from Kafka's `order.events`, through `kafkaOrderEvents` in [`src/modules/live/kafka.ts`](../src/modules/live/kafka.ts):

- The outbox row of an order event carries the version. `SaveOrder` knows `expectedVersion + 1` when it writes the row, so [`writeOutbox`](../packages/framework/src/outbox/outboxWriter.ts) adds it to the payload as `aggregateVersion`, next to the event's own fields. The version is exact, whatever was published before.
- Each process runs its own consumer group, `live-<random>`: every process needs every event, and a shared group would give each event to one process only. The group starts at the latest offset and commits nothing, so a process reports changes from the moment it starts and never replays history.
- A message is `{ id, aggregatetype, aggregateid, type, payload }`: `aggregateid` is the order id, and the payload is the event plus `aggregateVersion`, which the source separates again into `{ orderId, event, version }`. The topic is keyed by order id, so one order's events arrive in version order on one partition. A message it cannot read (not JSON, an unknown event type, no version) is skipped and logged.
- The relay publishes at-least-once, so an event can arrive twice; the connection drops it by its version.
- Starting does not wait for Kafka. If the first connection fails, the web role starts anyway, serves snapshots, and the source keeps reconnecting. Events published while it is disconnected are lost to the sockets watching; that is the gap the protocol does not detect (see below).

The `web` role does this when `KAFKA_BROKERS` is set (the `relay` role, in the same or another process, publishes the outbox to it). Without Kafka on Postgres there is no live-event source: the socket still serves each snapshot and still runs a cancel, but it reports no changes, because nothing carries them from the process that saved an order to the processes with sockets. In that mode a client that wants the current state unsubscribes and subscribes again.

### The route

`packages/framework/src/http/websocket.ts` adds `socketRoute(path, serve)`, and `createApp` takes an optional `sockets` list next to the routes. Each one is served as `GET path` by upgrading the request and calling `serve(socket, info)` with the open socket; a plain HTTP request to it answers `426`. Without `sockets`, `createApp` behaves as before.

The socket is a plain callback interface, with no library type in it (principle 9):

```ts
type WebSocketLike = {
  send(text: string): Promise<void>               // frames leave in call order; rejects once the socket is closed
  onMessage(listener: (text: string) => void): void
  onClose(listener: () => void): void             // once, whoever ended the connection
  close(code?: number, reason?: string): void
}
type SocketInfo = { url: URL; remoteAddress?: string }
```

Messages that arrive before `onMessage` is called are held and delivered to the first listener, so a route may await something first. The connection lives until either side closes it; a route that throws or rejects gets its connection closed with 1011. The package adapts this to Effect's `Socket` internally.

`liveRoute(hub)` is `GET /orders/live`. The hub keeps Effect inside, since it is application code that uses `PubSub`, `RcMap` and scopes well: `hub.serve(socket)` bridges `onMessage` into the connection's inbox, `onClose` into a signal that ends the connection's scope, and `send` into the output of each `send` task, and it returns a promise that resolves when the socket has closed.

```ts
const live = memoryLiveEvents()
const handlers = live.observe(backend.handlers)
const hub = await createLiveHub({ events: live.source, ...liveOperations({ handlers }) })
const app = createApp(routes, { handlers, sockets: [liveRoute(hub)] })
```

## Trying it

```sh
pnpm vitest run src/modules/live src/app/live.test.ts   # the protocol, its properties, and the shell over a real WebSocket
npx tla src/modules/live/snapshotRace.tla.ts -noGenerateSpecTE
```

With an app that serves `liveRoute(hub)` on port 3000 (the snippet above), any WebSocket client works. Node 26 has one built in:

```sh
node -e '
const socket = new WebSocket("ws://127.0.0.1:3000/orders/live")
socket.onopen = () => socket.send(JSON.stringify({ type: "subscribe", orderId: process.argv[1] }))
socket.onmessage = ({ data }) => console.log(data)
' ORDER_ID
```

Then place or cancel that order over HTTP, or send `{ "type": "cancel", "orderId": …, "reason": "customer" }` on the socket, and watch the event arrive.

## What the protocol does not do

- It does not detect a gap. It forwards any event newer than the last one sent, so a source that loses an event loses it for the connections watching. The model shows that nothing is lost when the topic is joined first and the topic delivers every change; a source that can lose events needs a resync (reload the snapshot when a version is skipped), which is not built.
- It does not replay history on subscribe: the snapshot is the starting point.
- A cancel sent for an order the connection does not follow works, and the answer is only an error if it failed.
