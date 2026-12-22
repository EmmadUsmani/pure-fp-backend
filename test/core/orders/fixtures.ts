import type { Result } from "@pure-fp-backend/framework"
import { Cents, ChargeId, HoldId, OrderId, Quantity, ShipmentId, Sku } from "../../../core/brand.ts"
import type { OrderLine } from "../../../core/orders/index.ts"
import { cancel, pay, place, reserve, ship } from "../../../core/orders/index.ts"

/** Test fixtures only: unwraps a constructor result that is known valid. */
const must = <E, A>(result: Result<E, A>): A => {
  if (!result.ok) throw new Error(`invalid fixture: ${JSON.stringify(result.error)}`)
  return result.value
}

export const orderId = (value: string) => must(OrderId(value))
export const sku = (value: string) => must(Sku(value))
export const holdId = (value: string) => must(HoldId(value))
export const chargeId = (value: string) => must(ChargeId(value))
export const shipmentId = (value: string) => must(ShipmentId(value))
export const cents = (value: number) => must(Cents(value))
export const quantity = (value: number) => must(Quantity(value))

export const line = (skuValue: string, quantityValue: number, unitPriceCentsValue: number): OrderLine => ({
  sku: sku(skuValue),
  quantity: quantity(quantityValue),
  unitPriceCents: cents(unitPriceCentsValue),
})

export const o1 = orderId("o-1")
export const lines = [line("sku-a", 2, 500), line("sku-b", 1, 250)] as const
export const total = cents(1250)
export const holds = [holdId("h-1"), holdId("h-2")] as const
export const otherHolds = [holdId("h-3")] as const
export const charge = chargeId("c-1")
export const otherCharge = chargeId("c-2")
export const shipment = shipmentId("s-1")
export const otherShipment = shipmentId("s-2")

export const pending = place(o1, lines, total)
export const reserved = reserve(pending, holds)
export const paid = pay(reserved, charge)
export const shipped = ship(paid, shipment)
export const cancelledFromPending = cancel(pending, "customer")
export const cancelledFromReserved = cancel(reserved, "outOfStock")
