import type { ChargeId, OrderId, Sku } from "../../../core/brand.ts"
import { checkout } from "../../../core/checkout/index.ts"
import { available, type StockItem } from "../../../core/inventory/index.ts"
import type { Order } from "../../../core/orders/index.ts"
import { replay } from "../../../core/workflow/index.ts"
import { checkoutWorkflowId } from "../../../adapters/runtime/index.ts"
import type { OutboxEvent } from "../../relay/eventBus.ts"
import type { History } from "../../../core/workflow/index.ts"
import type { WorkflowInstance } from "../../runtime/workflowStore.ts"
import type { World } from "./world.ts"

type CheckoutRun = { readonly instance: WorkflowInstance; readonly history: History }

/** Everything an invariant may look at, read straight from the stores (never through a faulted adapter). */
export type Snapshot = {
  readonly orders: ReadonlyMap<OrderId, Order>
  readonly stock: ReadonlyMap<Sku, StockItem>
  readonly initialStock: ReadonlyMap<Sku, number>
  /** Charges the provider made, per order, that no refund has taken back. */
  readonly netCharges: ReadonlyMap<OrderId, readonly ChargeId[]>
  /** The checkout instance of each order; undefined when it was never started. */
  readonly checkouts: ReadonlyMap<OrderId, CheckoutRun | undefined>
  readonly outbox: readonly OutboxEvent[]
  readonly published: readonly OutboxEvent[]
  readonly applied: readonly OutboxEvent[]
  /** What the simulation's clients still owe: placements without an answer, messages not yet accepted. */
  readonly unfinishedClientWork: number
}

export type Invariant = {
  readonly name: string
  /** `always`: true in every state, mid-flight included. `finished`: true once everything has quiesced. */
  readonly holds: "always" | "finished"
  /** A description of what is wrong, or undefined. */
  readonly check: (snapshot: Snapshot) => string | undefined
}

export const takeSnapshot = async (world: World): Promise<Snapshot> => {
  const orders = new Map([...world.orders.snapshot()].map(([id, { order }]) => [id, order]))
  const refunded = new Set<ChargeId>(world.provider.refunds())
  const chargesByOrder = Map.groupBy(
    world.provider.charges().filter(({ chargeId }) => !refunded.has(chargeId)),
    ({ authorizationId }) => world.authorizations.get(authorizationId),
  )
  const checkouts = new Map(
    await Promise.all(
      [...orders.keys()].map(async (orderId): Promise<[OrderId, CheckoutRun | undefined]> => [
        orderId,
        await world.store.load(checkoutWorkflowId(orderId)),
      ]),
    ),
  )
  return {
    orders,
    stock: new Map([...world.stock.snapshot()].map(([sku, { item }]) => [sku, item])),
    initialStock: world.initialStock,
    netCharges: new Map(
      [...orders.keys()].map((orderId) => [orderId, (chargesByOrder.get(orderId) ?? []).map(({ chargeId }) => chargeId)]),
    ),
    checkouts,
    outbox: world.relay.rows(),
    published: world.bus.published(),
    applied: world.consumer.applied(),
    unfinishedClientWork:
      world.placements.filter(({ orderId }) => orderId === undefined).length +
      [...world.webhooks, ...world.cancellations].filter(({ delivered }) => !delivered).length,
  }
}

const holdOrder = (holdId: string): string => holdId.slice(0, holdId.indexOf(":"))

const entries = <K, V>(map: ReadonlyMap<K, V>): readonly (readonly [K, V])[] => [...map]

const firstProblem = <A>(items: readonly A[], problem: (item: A) => string | undefined): string | undefined =>
  items.map(problem).find((found) => found !== undefined)

const isPaid = ({ status }: Order): boolean => status === "paid" || status === "shipped"

const duplicates = (events: readonly OutboxEvent[]): readonly string[] =>
  [...Map.groupBy(events, ({ id }) => id)].filter(([, group]) => group.length > 1).map(([id]) => id)

const settledHolds = (stock: ReadonlyMap<Sku, StockItem>) =>
  [...stock.values()].flatMap(({ settled }) => settled)

const activeHolds = (stock: ReadonlyMap<Sku, StockItem>) =>
  [...stock.values()].flatMap(({ holds }) => holds)

/** The properties the whole system must keep: nothing oversold, nobody charged twice, nothing lost or applied twice. */
export const invariants: readonly Invariant[] = [
  {
    name: "stock is never oversold",
    holds: "always",
    check: ({ stock }) =>
      firstProblem(entries(stock), ([sku, item]) =>
        available(item) < 0 ? `${sku} has ${item.onHand} on hand and ${item.holds.length} holds taking ${item.onHand - available(item)}` : undefined,
      ),
  },
  {
    name: "an order is never charged more than once",
    holds: "always",
    check: ({ netCharges }) =>
      firstProblem(entries(netCharges), ([orderId, charges]) =>
        charges.length > 1 ? `order ${orderId} has ${charges.length} net charges: ${charges.join(", ")}` : undefined,
      ),
  },
  {
    name: "a paid order is charged exactly once",
    holds: "always",
    check: ({ orders, netCharges }) =>
      firstProblem(entries(orders), ([orderId, order]) => {
        const charges = netCharges.get(orderId) ?? []
        return isPaid(order) && charges.length !== 1 ? `order ${orderId} is ${order.status} with ${charges.length} net charges` : undefined
      }),
  },
  {
    name: "holds are committed only for paid orders and never released for them",
    holds: "always",
    check: ({ orders, stock }) =>
      firstProblem(settledHolds(stock), ({ holdId, outcome }) => {
        const order = orders.get(holdOrder(holdId) as OrderId)
        if (outcome === "committed" && (order === undefined || !isPaid(order))) return `hold ${holdId} is committed but its order is ${order?.status}`
        if (outcome === "released" && order !== undefined && isPaid(order)) return `hold ${holdId} was released but its order is ${order.status}`
        return undefined
      }),
  },
  {
    name: "a finished checkout holds no stock",
    holds: "always",
    check: ({ stock, checkouts }) =>
      firstProblem(activeHolds(stock), ({ holdId }) => {
        const run = checkouts.get(holdOrder(holdId) as OrderId)
        return run?.instance.status === "completed" || run?.instance.status === "failed"
          ? `hold ${holdId} is still active after its checkout ${run.instance.status}`
          : undefined
      }),
  },
  {
    name: "no checkout fails and every history replays",
    holds: "always",
    check: ({ checkouts }) =>
      firstProblem(entries(checkouts), ([orderId, run]) => {
        if (run === undefined) return undefined
        if (run.instance.status === "failed") return `checkout of ${orderId} failed: ${run.instance.error}`
        const replayed = replay(checkout, run.instance.input as never, run.history)
        if (replayed.tag === "nonDeterminism" || replayed.tag === "historyTooLong") {
          return `checkout of ${orderId} does not replay: ${replayed.tag} at step ${replayed.path}`
        }
        return run.instance.status === "completed" && replayed.tag !== "done" ? `checkout of ${orderId} is completed but replays to ${replayed.tag}` : undefined
      }),
  },
  {
    name: "the consumer applies each event at most once",
    holds: "always",
    check: ({ applied }) => {
      const repeated = duplicates(applied)
      return repeated.length > 0 ? `applied more than once: ${repeated.join(", ")}` : undefined
    },
  },
  {
    name: "every order ends paid or cancelled, with its holds settled",
    holds: "finished",
    check: ({ orders, stock }) =>
      firstProblem(entries(orders), ([orderId, order]) => {
        if (order.status !== "paid" && order.status !== "cancelled") return `order ${orderId} ended ${order.status}`
        return firstProblem(order.lines, ({ sku }) => {
          const holdId = `${orderId}:${sku}`
          if (stock.get(sku)?.holds.some((hold) => hold.holdId === holdId) === true) return `hold ${holdId} of a ${order.status} order is still active`
          const outcome = stock.get(sku)?.settled.find((settled) => settled.holdId === holdId)?.outcome
          if (order.status === "paid") return outcome === "committed" ? undefined : `hold ${holdId} of a paid order is ${outcome ?? "missing"}`
          return outcome === "committed" ? `hold ${holdId} of a cancelled order was committed` : undefined
        })
      }),
  },
  {
    name: "an order is charged once if and only if it is paid",
    holds: "finished",
    check: ({ orders, netCharges }) =>
      firstProblem(entries(orders), ([orderId, order]) => {
        const charges = netCharges.get(orderId) ?? []
        return charges.length === (isPaid(order) ? 1 : 0) ? undefined : `order ${orderId} is ${order.status} with ${charges.length} net charges`
      }),
  },
  {
    name: "stock on hand is what was stocked minus what paid orders took",
    holds: "finished",
    check: ({ orders, stock, initialStock }) =>
      firstProblem(entries(initialStock), ([sku, initial]) => {
        const sold = [...orders.values()].filter(isPaid).flatMap(({ lines }) => lines).filter((line) => line.sku === sku).reduce((sum, line) => sum + line.quantity, 0)
        const onHand = stock.get(sku)?.onHand
        return onHand === initial - sold ? undefined : `${sku} has ${onHand} on hand, expected ${initial} - ${sold}`
      }),
  },
  {
    name: "every checkout completes, with an answer that matches its order",
    holds: "finished",
    check: ({ orders, checkouts }) =>
      firstProblem(entries(orders), ([orderId, order]) => {
        const run = checkouts.get(orderId)
        if (run === undefined) return `order ${orderId} has no checkout`
        if (run.instance.status !== "completed") return `checkout of ${orderId} is ${run.instance.status}`
        const output = run.instance.output as { readonly ok: boolean } | undefined
        return output?.ok === isPaid(order) ? undefined : `checkout of ${orderId} answered ${JSON.stringify(output)} but the order is ${order.status}`
      }),
  },
  {
    name: "every saved event is published at least once",
    holds: "finished",
    check: ({ outbox, published }) => {
      const seen = new Set(published.map(({ id }) => id))
      const missing = outbox.filter(({ id }) => !seen.has(id)).map(({ id }) => id)
      return missing.length > 0 ? `never published: ${missing.join(", ")}` : undefined
    },
  },
  {
    name: "the consumer applies every event exactly once",
    holds: "finished",
    check: ({ outbox, applied }) => {
      const saved = outbox.map(({ id }) => id).sort()
      const handled = applied.map(({ id }) => id).sort()
      return JSON.stringify(saved) === JSON.stringify(handled)
        ? undefined
        : `saved ${saved.length} events but applied ${handled.length}: missing ${saved.filter((id) => !handled.includes(id)).join(", ") || "none"}`
    },
  },
  {
    name: "every client request was eventually answered",
    holds: "finished",
    check: ({ unfinishedClientWork }) => (unfinishedClientWork === 0 ? undefined : `${unfinishedClientWork} client requests never got an answer`),
  },
]
