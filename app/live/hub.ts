import type { Result } from "@pure-fp-backend/framework"
import type { WebSocketLike } from "@pure-fp-backend/framework/http"
import { Deferred, Effect, Exit, Option, PubSub, Queue, RcMap, Ref, Scope, Stream } from "effect"
import type { OrderId } from "../../core/brand.ts"
import type { OrderSnapshot } from "../../core/live/index.ts"
import type { CancelReason } from "../../core/orders/index.ts"
import type { OrderEventSource, VersionedOrderEvent } from "./orderEventSource.ts"
import { emptySession, stepSession, type Input, type Task } from "./session.ts"

type Failure = { readonly tag: string }

export type LiveHubOptions = {
  readonly events: OrderEventSource
  /** The order and the version it is stored at, read the way the HTTP route reads an order. */
  readonly loadOrder: (orderId: OrderId) => Promise<Result<Failure, OrderSnapshot>>
  /** Cancels the order with the same workflow the HTTP route runs. */
  readonly runCancel: (orderId: OrderId, reason: CancelReason) => Promise<Result<Failure, unknown>>
}

export type LiveHub = {
  /** Serves one open socket; resolves once it has closed, and its subscriptions end with it. */
  readonly serve: (socket: WebSocketLike) => Promise<void>
  /** The orders somebody is subscribed to: a topic exists from the first subscriber to the last. */
  topics(): Promise<readonly OrderId[]>
  close(): Promise<void>
}

type Topic = PubSub.PubSub<VersionedOrderEvent>

/** One subscription of one connection: a scope that holds the topic and the subscription to it. */
type Subscription = Scope.Closeable

const openTopic: (orderId: OrderId) => Effect.Effect<Topic, never, Scope.Scope> = () =>
  Effect.acquireRelease(PubSub.unbounded<VersionedOrderEvent>(), (topic) => PubSub.shutdown(topic))

const unavailable = (): Failure => ({ tag: "Unavailable" })

const attempt = <A>(run: () => Promise<Result<Failure, A>>) =>
  Effect.tryPromise({ try: run, catch: unavailable }).pipe(
    Effect.map((result): Result<Failure, A> => result),
    Effect.catch((failure) => Effect.succeed<Result<Failure, A>>({ ok: false, error: failure })),
  )

const publishTo = (topics: RcMap.RcMap<OrderId, Topic>) => (event: VersionedOrderEvent) =>
  RcMap.getOption(topics, event.orderId).pipe(
    Effect.flatMap(Option.match({ onNone: () => Effect.void, onSome: (topic) => PubSub.publish(topic, event) })),
    Effect.scoped,
  )

const serveConnection = (topics: RcMap.RcMap<OrderId, Topic>, { loadOrder, runCancel }: Omit<LiveHubOptions, "events">) =>
  (socket: WebSocketLike) =>
    Effect.gen(function* () {
      const connection = yield* Scope.Scope
      const inbox = yield* Queue.unbounded<Input>()
      const closed = yield* Deferred.make<void>()
      socket.onMessage((text) => {
        Queue.offerUnsafe(inbox, { tag: "frame", text })
      })
      socket.onClose(() => {
        Deferred.doneUnsafe(closed, Effect.void)
      })
      const subscriptions = yield* Ref.make<ReadonlyMap<OrderId, Subscription>>(new Map())

      const leave = (orderId: OrderId) =>
        Ref.modify(subscriptions, (all) => [all.get(orderId), new Map([...all].filter(([id]) => id !== orderId))] as const).pipe(
          Effect.flatMap((subscription) =>
            subscription === undefined ? Effect.void : Scope.close(subscription, Exit.void),
          ),
        )

      // The subscription to the topic exists before this returns: nothing published after it can be missed.
      const join = (orderId: OrderId, epoch: number) =>
        Effect.gen(function* () {
          const subscription = yield* Scope.fork(connection)
          const topic = yield* RcMap.get(topics, orderId).pipe(Scope.provide(subscription))
          const events = yield* PubSub.subscribe(topic).pipe(Scope.provide(subscription))
          yield* Stream.fromSubscription(events).pipe(
            Stream.runForEach(({ event, version }) => Queue.offer(inbox, { tag: "event", epoch, orderId, event, version })),
            Effect.forkIn(subscription),
          )
          yield* Ref.update(subscriptions, (all) => new Map([...all, [orderId, subscription]]))
        })

      const snapshotInput = (orderId: OrderId, epoch: number): Effect.Effect<Input> =>
        attempt(() => loadOrder(orderId)).pipe(
          Effect.map((loaded) =>
            loaded.ok
              ? { tag: "snapshot", epoch, orderId, order: loaded.value.order, version: loaded.value.version }
              : { tag: "snapshotFailed", epoch, orderId, failure: loaded.error },
          ),
        )

      const load = (orderId: OrderId, epoch: number) =>
        Ref.get(subscriptions).pipe(
          Effect.flatMap((all) => {
            const subscription = all.get(orderId)
            return subscription === undefined
              ? Effect.void
              : snapshotInput(orderId, epoch).pipe(Effect.flatMap((input) => Queue.offer(inbox, input)), Effect.forkIn(subscription))
          }),
        )

      const cancel = (orderId: OrderId, reason: CancelReason) =>
        attempt(() => runCancel(orderId, reason)).pipe(
          Effect.flatMap((cancelled) =>
            cancelled.ok ? Effect.void : Queue.offer(inbox, { tag: "commandFailed", orderId, failure: cancelled.error }),
          ),
          Effect.forkIn(connection),
        )

      const carryOut = ({ output, epoch }: Task): Effect.Effect<void, Failure> => {
        switch (output.kind) {
          case "send":
            return Effect.tryPromise({ try: () => socket.send(JSON.stringify(output.message)), catch: unavailable })
          case "subscribeTopic":
            return join(output.orderId, epoch)
          case "unsubscribeTopic":
            return leave(output.orderId)
          case "loadSnapshot":
            return load(output.orderId, epoch)
          case "runCancel":
            return cancel(output.orderId, output.reason)
        }
      }

      const session = Stream.fromQueue(inbox).pipe(
        Stream.mapAccum(() => emptySession, stepSession),
        Stream.runForEach(carryOut),
      )

      yield* Effect.raceFirst(Deferred.await(closed), session)
    }).pipe(
      Effect.scoped,
      Effect.catch(() => Effect.void),
    )

/**
 * The fan-out from order events to open sockets. Each order that somebody follows has one `PubSub` topic, made at its
 * first subscriber and dropped with its last. A connection joins the topic before it loads its snapshot, which is
 * what makes the snapshot race impossible (see `core/live/connection.ts`).
 */
export const createLiveHub = async ({ events, ...operations }: LiveHubOptions): Promise<LiveHub> => {
  const scope = await Effect.runPromise(Scope.make())
  const topics = await Effect.runPromise(
    RcMap.make({ lookup: openTopic }).pipe(Scope.provide(scope)),
  )
  // Events reach the topics one at a time, in the order the source reported them.
  const feed = await Effect.runPromise(Queue.unbounded<VersionedOrderEvent>())
  await Effect.runPromise(
    Stream.fromQueue(feed).pipe(Stream.runForEach(publishTo(topics)), Effect.forkIn(scope), Effect.asVoid),
  )
  const listening = await events.listen((event) => {
    Queue.offerUnsafe(feed, event)
  })
  return {
    serve: (socket) => Effect.runPromise(serveConnection(topics, operations)(socket)),
    topics: () => Effect.runPromise(RcMap.keys(topics).pipe(Effect.map((keys) => [...keys]))),
    close: async () => {
      await listening.close()
      await Effect.runPromise(Scope.close(scope, Exit.void))
    },
  }
}
