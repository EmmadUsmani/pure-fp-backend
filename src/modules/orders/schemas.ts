import { Schema } from "effect"
import { Cents, Quantity, Sku } from "../../shared/brand.pure.ts"
import { domainValue } from "../../shared/wire.ts"
import type { CancelReason } from "./types.pure.ts"

export const OrderLineSchema = Schema.Struct({
  sku: domainValue(Schema.String, Sku),
  quantity: domainValue(Schema.Number, Quantity),
  unitPriceCents: domainValue(Schema.Number, Cents),
})

export const CancelReasonSchema: Schema.Codec<CancelReason> = Schema.Literals([
  "customer",
  "outOfStock",
  "paymentFailed",
  "paymentTimeout",
])
