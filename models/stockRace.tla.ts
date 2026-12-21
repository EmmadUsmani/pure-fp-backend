import { Cents, OrderId, Quantity, Sku } from "../core/brand.ts"
import { available, emptyStock, LoadStock, reserveStock, SaveStock } from "../core/inventory/index.ts"
import type { StockItem } from "../core/inventory/index.ts"
import { err, ok } from "../core/result.ts"
import type { Result } from "../core/result.ts"
import { defineWorkflow, replay, saga } from "../core/workflow/index.ts"
import type { History, Request } from "../core/workflow/index.ts"

/**
 * Two checkouts race for the last unit of one SKU. Each runs the real `reserveStock` (inside the real `saga`)
 * through the real `replay`, against one shared store whose saves succeed only at the version the caller loaded.
 * `stepA` and `stepB` each answer the next request of their instance, so every interleaving of loads and saves is explored.
 */

const ORDER_A = "oA"
const ORDER_B = "oB"

/** The pools are literals that satisfy the brand constructors, so the cast never hides a failure. */
const unwrap = <A>(result: Result<unknown, A>): A => (result as { readonly value: A }).value

const sku = unwrap(Sku("a"))
const line = { sku, quantity: unwrap(Quantity(1)), unitPriceCents: unwrap(Cents(500)) }

type Reserved = ReturnType<typeof reserveStock> extends Generator<Request, infer Output, unknown> ? Output : never

const reserveOne = defineWorkflow({ name: "reserve-one" }, (input: { readonly orderId: OrderId }) =>
  saga(reserveStock(input.orderId, line)),
)

/** Where an instance stands after replaying its `history`: the request it asks for next, or its final output. */
type Standing =
  | { readonly tag: "next"; readonly path: string; readonly request: Request }
  | { readonly tag: "done"; readonly output: Reserved }
  | { readonly tag: "nonDeterminism" | "historyTooLong" }

type Instance = { readonly input: { readonly orderId: OrderId }; readonly history: History; readonly standing: Standing }

type Store = { readonly item: StockItem; readonly version: number }

const standing = (input: Instance["input"], history: History): Standing => {
  const replayed = replay(reserveOne, input, history)
  return replayed.tag === "next" || replayed.tag === "done" ? replayed : { tag: replayed.tag }
}

const startInstance = (orderId: string): Instance => {
  const input = { orderId: unwrap(OrderId(orderId)) }
  return { input, history: [], standing: standing(input, []) }
}

const lastUnit = (): Store => ({
  item: { ...emptyStock(sku), onHand: unwrap(Quantity(1)) },
  version: 1,
})

let a: Instance = startInstance(ORDER_A)
let b: Instance = startInstance(ORDER_B)
let store: Store = lastUnit()

/** The store's answer to one request: a load reads, a save writes only when `expectedVersion` is the stored version. */
const perform = (request: Request, before: Store): { readonly store: Store; readonly result: unknown } => {
  if (request.type === LoadStock.type) {
    return { store: before, result: ok({ item: before.item, version: before.version }) }
  }
  if (request.type === SaveStock.type) {
    const { item, expectedVersion } = request.payload as { readonly item: StockItem; readonly expectedVersion: number }
    return expectedVersion === before.version
      ? { store: { item, version: before.version + 1 }, result: ok({ version: before.version + 1 }) }
      : { store: before, result: err({ tag: "VersionConflict", expected: expectedVersion, actual: before.version }) }
  }
  throw new Error(`the model does not answer ${request.type}`)
}

type Moved = { readonly instance: Instance; readonly store: Store }

/** Answers the instance's next request against the shared store and records it; `undefined` once the instance is done. */
const advance = (instance: Instance, before: Store): Moved | undefined => {
  if (instance.standing.tag !== "next") return undefined
  const { path, request } = instance.standing
  const performed = perform(request, before)
  const history = [...instance.history, { path, request, result: performed.result }]
  return { instance: { ...instance, history, standing: standing(instance.input, history) }, store: performed.store }
}

/**
 * Instance A answers its next request against the shared store.
 * @fair
 */
export const stepA = () => {
  const moved = advance(a, store)
  if (moved === undefined) return
  a = moved.instance
  store = moved.store
}

/**
 * Instance B answers its next request against the shared store.
 * @fair
 */
export const stepB = () => {
  const moved = advance(b, store)
  if (moved === undefined) return
  b = moved.instance
  store = moved.store
}

const outputOf = (instance: Instance): Reserved | undefined =>
  instance.standing.tag === "done" ? instance.standing.output : undefined

const bothDone = () => a.standing.tag === "done" && b.standing.tag === "done"

const holdsOf = (orderId: string) => store.item.holds.filter((hold) => hold.orderId === orderId)

/** Reserved units never exceed the units on hand. */
export const neverOversold = () => available(store.item) >= 0

/** With one unit on hand, at most one order holds it. */
export const atMostOneHoldWins = () => store.item.holds.length <= 1

/** An instance that reports success holds exactly its unit, and one that reports failure holds nothing. */
export const outcomeMatchesHolds = () =>
  [
    { instance: a, orderId: ORDER_A },
    { instance: b, orderId: ORDER_B },
  ].every(({ instance, orderId }) => {
    const output = outputOf(instance)
    return output === undefined || holdsOf(orderId).length === (output.ok ? 1 : 0)
  })

/**
 * When both are done, one reserved and the other got `InsufficientStock`. `TooMuchContention` is not allowed here
 * because it is unreachable: a save only conflicts after the rival saved, and the rival saves once.
 */
export const loserFailsCleanly = () => {
  const outputA = outputOf(a)
  const outputB = outputOf(b)
  if (outputA === undefined || outputB === undefined) return true
  const [winner, loser] = outputA.ok ? [outputA, outputB] : [outputB, outputA]
  return winner.ok && !loser.ok && loser.error.tag === "InsufficientStock"
}

export const replayIsDeterministic = () =>
  (a.standing.tag === "next" || a.standing.tag === "done") && (b.standing.tag === "next" || b.standing.tag === "done")

/** @eventually */
export const bothFinish = () => bothDone()
