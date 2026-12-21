import { versionedStore } from "../../../adapters/memory/versionedStore.ts"
import type { ChargeId, Sku } from "../../../core/brand.ts"
import { emptyStock, LoadStock, SaveStock, type StockItem } from "../../../core/inventory/index.ts"
import { LoadOrder, SaveOrder, type Order } from "../../../core/orders/index.ts"
import { CapturePayment, VoidAuthorization } from "../../../core/payments/index.ts"
import { err, ok } from "../../../core/result.ts"
import { All, AwaitAny, Now, SleepUntil, type Request } from "../../../core/workflow/index.ts"
import { chargeId, quantity } from "../orders/fixtures.ts"

export type AwaitScript =
  | { readonly signal: "payment.authorized"; readonly payload: unknown }
  | { readonly signal: "order.cancelled" }
  | "timeout"

export type Blip = "notApplied" | "applied"

export type WorldOptions = {
  readonly orders?: readonly Order[]
  readonly stock?: readonly { readonly sku: Sku; readonly onHand: number }[]
  readonly awaited?: AwaitScript
  /** `unavailable` gets no answer and charges nothing; `unavailableCharged` gets no answer although the provider charged. */
  readonly capture?: "ok" | "declined" | "unavailable" | "unavailableCharged"
  /** The n-th storage request (0-based, counting every `orders/*` and `inventory/*` request) answers Unavailable; "applied" saves first. */
  readonly blips?: ReadonlyMap<number, Blip>
  /** The first n voids of an authorization get no answer and refund nothing, as a provider outage would. */
  readonly voidsWithoutAnswer?: number
  /** Runs when a capture is answered `ok`: lets a test interfere the way another actor would. */
  readonly onCapture?: (world: World) => void
  readonly nowEpochMillis?: number
}

export type Charge = {
  readonly chargeId: ChargeId
  readonly authorizationId: string
  readonly amountCents: number
}

type AllPayload = { readonly requests: readonly Request[] }

export const authorized = (authorizationId = "auth-1"): AwaitScript => ({
  signal: "payment.authorized",
  payload: { authorizationId },
})

const unavailable = (request: Request) => err({ tag: "Unavailable", requestType: request.type, detail: "scripted" })

/**
 * A pure-ish fake of everything a checkout asks for: order and stock tables with real version checks,
 * scripted signals and capture outcomes, a fixed clock and injectable storage blips.
 */
export const makeWorld = (options: WorldOptions = {}) => {
  const orders = versionedStore<string, Order>((options.orders ?? []).map((order) => [order.id, order]))
  const stock = versionedStore<string, StockItem>(
    (options.stock ?? []).map(({ sku, onHand }) => [sku, { ...emptyStock(sku), onHand: quantity(onHand) }]),
  )
  const requests: Request[] = []
  const charges: Charge[] = []
  const refunds: ChargeId[] = []
  const state = { storageRequests: 0, voidRequests: 0 }

  const answerStorage = (request: Request): unknown => {
    switch (request.type) {
      case LoadOrder.type: {
        const stored = orders.load((request.payload as { orderId: string }).orderId)
        return ok({ order: stored?.value, version: stored?.version ?? 0 })
      }
      case SaveOrder.type: {
        const { order, expectedVersion } = request.payload as { order: Order; expectedVersion: number }
        return orders.save(order.id, order, expectedVersion)
      }
      case LoadStock.type: {
        const { sku } = request.payload as { sku: Sku }
        const stored = stock.load(sku)
        return ok({ item: stored?.value ?? emptyStock(sku), version: stored?.version ?? 0 })
      }
      case SaveStock.type: {
        const { item, expectedVersion } = request.payload as { item: StockItem; expectedVersion: number }
        return stock.save(item.sku, item, expectedVersion)
      }
      default:
        throw new Error(`the fake world does not answer ${request.type}`)
    }
  }

  const storage = (request: Request): unknown => {
    const blip = options.blips?.get(state.storageRequests)
    state.storageRequests += 1
    if (blip === undefined) return answerStorage(request)
    if (blip === "applied" && (request.type === SaveOrder.type || request.type === SaveStock.type)) answerStorage(request)
    return unavailable(request)
  }

  const awaited = (): unknown => {
    const script = options.awaited ?? authorized()
    return script === "timeout" ? err({ tag: "Timeout" }) : ok(script)
  }

  const charge = (request: Request): Charge => {
    const { authorizationId, amountCents } = request.payload as { authorizationId: string; amountCents: number }
    const charged = { chargeId: chargeId(`charge-${charges.length + 1}`), authorizationId, amountCents }
    charges.push(charged)
    return charged
  }

  const capture = (request: Request): unknown => {
    const mode = options.capture ?? "ok"
    if (mode === "declined") return err({ tag: "PaymentDeclined" })
    if (mode === "unavailable") return unavailable(request)
    const charged = charge(request)
    if (mode === "unavailableCharged") return unavailable(request)
    options.onCapture?.(world)
    return ok({ chargeId: charged.chargeId })
  }

  /** Refunds every charge made against the authorization, once. */
  const voidAuthorization = (request: Request, authorizationId: string): unknown => {
    state.voidRequests += 1
    if (state.voidRequests <= (options.voidsWithoutAnswer ?? 0)) return unavailable(request)
    charges
      .filter((charged) => charged.authorizationId === authorizationId && !refunds.includes(charged.chargeId))
      .forEach((charged) => refunds.push(charged.chargeId))
    return ok(undefined)
  }

  const respond = (request: Request): unknown => {
    requests.push(request)
    switch (request.type) {
      case All.type:
        return ok((request.payload as AllPayload).requests.map(respond))
      case Now.type:
        return ok({ epochMillis: options.nowEpochMillis ?? 1_000_000 })
      case SleepUntil.type:
        return ok(undefined)
      case AwaitAny.type:
        return awaited()
      case CapturePayment.type:
        return capture(request)
      case VoidAuthorization.type:
        return voidAuthorization(request, (request.payload as { authorizationId: string }).authorizationId)
      default:
        return storage(request)
    }
  }

  const world = {
    respond,
    requests,
    charges,
    refunds,
    order: (orderId: string): Order | undefined => orders.load(orderId)?.value,
    putOrder: (order: Order) => orders.save(order.id, order, orders.load(order.id)?.version ?? 0),
    stockItem: (sku: string): StockItem | undefined => stock.load(sku)?.value,
    activeHolds: () => [...stock.entries().values()].flatMap(({ value }) => value.holds),
    types: () => requests.map((request) => request.type),
  }
  return world
}

export type World = ReturnType<typeof makeWorld>
