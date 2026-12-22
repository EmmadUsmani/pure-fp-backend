import { captureCall } from "../adapters/payments/client.ts"
import { Cents, ChargeId, OrderId, Quantity, Sku, type IdempotencyKey } from "../core/brand.ts"
import { checkout } from "../core/checkout/index.ts"
import { decide as decideStock, emptyStock, evolve as evolveStock, LoadStock, SaveStock } from "../core/inventory/index.ts"
import type { StockItem } from "../core/inventory/index.ts"
import { decide as decideOrder, evolve as evolveOrder, LoadOrder, SaveOrder } from "../core/orders/index.ts"
import type { Order } from "../core/orders/index.ts"
import { CapturePayment, VoidAuthorization } from "../core/payments/index.ts"
import { err, ok } from "../core/result.ts"
import type { Result } from "../core/result.ts"
import { All, AwaitAny, Now, replay, SleepUntil, stepKey } from "../core/workflow/index.ts"
import type { History, PayloadOf, Request } from "../core/workflow/index.ts"

/**
 * The checkout saga, driven through the real `replay` against a small fake world: one order with one line,
 * one SKU with one unit, and a payment provider that deduplicates charges by the idempotency key in the call it receives.
 * The call is built by the real `captureCall` from `adapters/payments`, so the model checks that adapter code too.
 * Each action answers the request the workflow asks for next, in every way the world could answer it.
 * An `All` request answers every item with the same outcome, and with one line it has one item.
 * At most `FAULT_BUDGET` faults happen per run: a crash, or a storage or provider blip.
 */

type Outcome =
  | "ok"
  | "declined"
  | "unavailable"
  | "unavailableApplied"
  | "conflict"
  | "badPayload"
  | "cancelled"
  | "timeout"

/** What the provider remembers of a capture; `key` is the idempotency key it was called with, if any. */
type Charge = { readonly key: string | undefined; readonly chargeId: ChargeId; readonly authorizationId: string }

type World = {
  readonly order: Order
  readonly orderVersion: number
  readonly stock: StockItem
  readonly stockVersion: number
  /** True from the customer's approval until the provider voids the authorization. */
  readonly authorized: boolean
  /** The provider's charges: one per idempotency key it was called with, and one for every call without a key. */
  readonly charges: readonly Charge[]
  readonly refunds: readonly ChargeId[]
  /** Storage and provider blips so far. Together with the crashes they stay within `FAULT_BUDGET`, so retries terminate. */
  readonly blips: number
}

type Performed = { readonly world: World; readonly result: unknown }

const WORKFLOW_ID = "checkout-o1"
const FAULT_BUDGET = 1
const AUTHORIZATION_ID = "auth-1"

/** The pools are literals that satisfy the brand constructors, so the cast never hides a failure. */
const unwrap = <A>(result: Result<unknown, A>): A => (result as { readonly value: A }).value

const orderId = unwrap(OrderId("o1"))
const sku = unwrap(Sku("a"))

const placedOrder = (): Order => {
  const line = { sku, quantity: unwrap(Quantity(1)), unitPriceCents: unwrap(Cents(500)) }
  const events = unwrap(decideOrder(undefined, { type: "PlaceOrder", orderId, lines: [line] }))
  return events.reduce<Order | undefined>(evolveOrder, undefined) as Order
}

const stockedItem = (): StockItem =>
  unwrap(decideStock(emptyStock(sku), { type: "Restock", quantity: unwrap(Quantity(1)) })).reduce(
    evolveStock,
    emptyStock(sku),
  )

/** Where the workflow stands after replaying `history`: the request it asks for next, or why it asks for none. */
type Standing =
  | { readonly tag: "next"; readonly path: string; readonly request: Request }
  | { readonly tag: "done" | "nonDeterminism" | "historyTooLong" }

const input = { orderId }

const standing = (recorded: History): Standing => {
  const next = replay(checkout, input, recorded)
  return next.tag === "next" ? next : { tag: next.tag }
}

let history: History = []
let next: Standing = standing([])
let world: World = {
  order: placedOrder(),
  orderVersion: 1,
  stock: stockedItem(),
  stockVersion: 1,
  authorized: false,
  charges: [],
  refunds: [],
  blips: 0,
}
let crashes = 0

const unavailable = (request: Request) => err({ tag: "Unavailable", requestType: request.type, detail: "model" })

const versionConflict = (expected: number, actual: number) => err({ tag: "VersionConflict", expected, actual })

const spend = (before: World, blips: number): World => ({ ...before, blips: before.blips + blips })

const refund = (before: World, chargeIds: readonly ChargeId[]): World => ({
  ...before,
  refunds: [...before.refunds, ...chargeIds.filter((chargeId) => !before.refunds.includes(chargeId))],
})

type Versioned<A> = { readonly value: A; readonly version: number }

type Answers = Partial<Record<Outcome, () => Performed | undefined>>

/** The way the world answers for `outcome`; `undefined` when it could not answer that way. */
const answer = (outcome: Outcome, answers: Answers): Performed | undefined => answers[outcome]?.()

/** A load never changes the world, so a load with no answer is not modelled: the retry would be the same load. */
const performLoad = (outcome: Outcome, before: World, row: Versioned<unknown>, key: string): Performed | undefined =>
  answer(outcome, { ok: () => ({ world: before, result: ok({ [key]: row.value, version: row.version }) }) })

/**
 * A save needs the stored version to match. `saved` is the world after it applies and `contended` the world after
 * a concurrent writer bumped the version without touching the row.
 */
const performSave = (
  request: Request,
  outcome: Outcome,
  before: World,
  storedVersion: number,
  saved: World,
  contended: World,
): Performed | undefined => {
  const { expectedVersion } = request.payload as { readonly expectedVersion: number }
  const matches = expectedVersion === storedVersion
  return answer(outcome, {
    ok: () =>
      matches
        ? { world: saved, result: ok({ version: storedVersion + 1 }) }
        : { world: before, result: versionConflict(expectedVersion, storedVersion) },
    conflict: () =>
      matches ? { world: spend(contended, 1), result: versionConflict(expectedVersion, storedVersion + 1) } : undefined,
    unavailableApplied: () => (matches ? { world: spend(saved, 1), result: unavailable(request) } : undefined),
  })
}

const performOrderSave = (request: Request, outcome: Outcome, before: World): Performed | undefined => {
  const { order } = request.payload as { readonly order: Order }
  const orderVersion = before.orderVersion + 1
  return performSave(request, outcome, before, before.orderVersion, { ...before, order, orderVersion }, { ...before, orderVersion })
}

const performStockSave = (request: Request, outcome: Outcome, before: World): Performed | undefined => {
  const { item } = request.payload as { readonly item: StockItem }
  const stockVersion = before.stockVersion + 1
  return performSave(request, outcome, before, before.stockVersion, { ...before, stock: item, stockVersion }, { ...before, stockVersion })
}

const performAwait = (outcome: Outcome, before: World): Performed | undefined =>
  answer(outcome, {
    ok: () => ({
      world: { ...before, authorized: true },
      result: ok({ signal: "payment.authorized", payload: { authorizationId: AUTHORIZATION_ID } }),
    }),
    badPayload: () => ({ world: before, result: ok({ signal: "payment.authorized", payload: {} }) }),
    cancelled: () => ({ world: before, result: ok({ signal: "order.cancelled", payload: null }) }),
    timeout: () => ({ world: before, result: err({ tag: "Timeout" }) }),
  })

/** The provider charges at most once per idempotency key it is given and answers a repeat with the first charge. */
const performCapture = (request: Request, outcome: Outcome, before: World, idempotencyKey: IdempotencyKey): Performed | undefined => {
  const call = captureCall(request.payload as PayloadOf<ReturnType<typeof CapturePayment.make>>, { idempotencyKey })
  const earlier = call.idempotencyKey === undefined ? undefined : before.charges.find((charge) => charge.key === call.idempotencyKey)
  const charge: Charge = earlier ?? {
    key: call.idempotencyKey,
    chargeId: unwrap(ChargeId(`charge-${before.charges.length + 1}`)),
    authorizationId: AUTHORIZATION_ID,
  }
  const charged: World = earlier === undefined ? { ...before, charges: [...before.charges, charge] } : before
  return answer(outcome, {
    ok: () =>
      before.authorized || earlier !== undefined ? { world: charged, result: ok({ chargeId: charge.chargeId }) } : undefined,
    declined: () => (earlier === undefined ? { world: before, result: err({ tag: "PaymentDeclined" }) } : undefined),
    unavailable: () => ({ world: before, result: unavailable(request) }),
    unavailableApplied: () =>
      before.authorized && earlier === undefined ? { world: charged, result: unavailable(request) } : undefined,
  })
}

/** Refunds every charge made against the authorization and voids it. Idempotent. */
const performVoid = (request: Request, outcome: Outcome, before: World): Performed | undefined => {
  const { authorizationId } = request.payload as { readonly authorizationId: string }
  const charged = before.charges.filter((charge) => charge.authorizationId === authorizationId)
  return answer(outcome, {
    ok: () => ({
      world: { ...refund(before, charged.map((charge) => charge.chargeId)), authorized: false },
      result: ok(null),
    }),
    unavailable: () => ({ world: spend(before, 1), result: unavailable(request) }),
  })
}

/** Answers `request` with `outcome` against `before`; `undefined` when the world could not answer that way. */
const perform = (request: Request, path: string, outcome: Outcome, before: World): Performed | undefined => {
  switch (request.type) {
    case All.type: {
      const requests = (request.payload as { readonly requests: readonly Request[] }).requests
      const items = requests.reduce<{ readonly world: World; readonly results: readonly unknown[] } | undefined>(
        (soFar, item, index) => {
          const performed = soFar === undefined ? undefined : perform(item, `${path}.${index}`, outcome, soFar.world)
          return performed === undefined || soFar === undefined
            ? undefined
            : { world: performed.world, results: [...soFar.results, performed.result] }
        },
        { world: before, results: [] },
      )
      return items === undefined ? undefined : { world: items.world, result: ok(items.results) }
    }
    case Now.type:
      return outcome === "ok" ? { world: before, result: ok({ epochMillis: 1000 }) } : undefined
    case SleepUntil.type:
      return outcome === "ok" ? { world: before, result: ok(null) } : undefined
    case AwaitAny.type:
      return performAwait(outcome, before)
    case LoadOrder.type:
      return performLoad(outcome, before, { value: before.order, version: before.orderVersion }, "order")
    case SaveOrder.type:
      return performOrderSave(request, outcome, before)
    case LoadStock.type:
      return performLoad(outcome, before, { value: before.stock, version: before.stockVersion }, "item")
    case SaveStock.type:
      return performStockSave(request, outcome, before)
    case CapturePayment.type:
      return performCapture(request, outcome, before, stepKey(WORKFLOW_ID, path))
    case VoidAuthorization.type:
      return performVoid(request, outcome, before)
    default:
      throw new Error(`the model does not answer ${request.type}`)
  }
}

/**
 * Answers the workflow's next request with `outcome`, as the runtime would record it.
 * @fair
 */
export const respond = (outcome: Outcome) => {
  if (next.tag !== "next") return
  const performed = perform(next.request, next.path, outcome, world)
  if (performed === undefined || performed.world.blips + crashes > FAULT_BUDGET) return
  world = performed.world
  history = [...history, { path: next.path, request: next.request, result: performed.result }]
  next = standing(history)
}

/** The process dies after the world applied the request but before the history recorded it: the step re-runs on resume. */
export const crashBeforeRecord = () => {
  if (world.blips + crashes >= FAULT_BUDGET) return
  if (next.tag !== "next") return
  const performed = perform(next.request, next.path, "ok", world)
  if (performed === undefined) return
  world = performed.world
  crashes = crashes + 1
}

const finished = () => next.tag === "done"

const netCharges = () => world.charges.length - world.refunds.length

export const atMostOneCharge = () => world.charges.length <= 1

export const noLeakedHolds = () => !finished() || world.stock.holds.length === 0

export const paidMeansCharged = () =>
  !finished() ||
  world.order.status !== "paid" ||
  (netCharges() === 1 &&
    world.stock.holds.length === 0 &&
    world.stock.settled.some((settled) => settled.outcome === "committed"))

export const cancelledMeansRefunded = () => !finished() || world.order.status !== "cancelled" || netCharges() === 0

export const replayIsDeterministic = () => next.tag === "next" || next.tag === "done"

/** @eventually */
export const checkoutFinishes = () => finished()
