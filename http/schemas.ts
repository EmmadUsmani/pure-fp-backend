import type { InvalidValue, Result } from "@pure-fp-backend/framework"
import { Effect, Schema, SchemaGetter, SchemaIssue } from "effect"
import type { RouteInput, StandardSchemaV1 } from "@pure-fp-backend/framework/http"
import { Cents, OrderId, Quantity, Sku } from "../core/brand.ts"
import type { CancelReason } from "../core/orders/index.ts"

/**
 * A wire value that is only accepted if the domain constructor accepts it, and decoded to the branded
 * type. The domain constructors stay the single source of truth for what a valid id or amount is.
 */
export const domainValue = <Raw, A extends Raw>(
  raw: Schema.Codec<Raw>,
  construct: (value: Raw) => Result<InvalidValue, A>,
) => {
  const isRaw = Schema.is(raw)
  const isDomainValue = (value: unknown): value is A => isRaw(value) && construct(value).ok
  return raw.pipe(
    Schema.decodeTo(Schema.declare(isDomainValue), {
      decode: SchemaGetter.transformEffect((value: Raw) => {
        const constructed = construct(value)
        return constructed.ok
          ? Effect.succeed(constructed.value)
          : Effect.fail(new SchemaIssue.InvalidValue({ message: `Invalid ${constructed.error.kind}` }, value))
      }),
      encode: SchemaGetter.passthroughSubtype(),
    }),
  )
}

export const OrderIdSchema = domainValue(Schema.String, OrderId)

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

/**
 * Validates `{ params, query, body }` against `schema` and gives the workflow only what it takes.
 * The result is a Standard Schema, so the framework never sees which library produced it.
 */
export const routeInput = <S extends Schema.Codec<unknown>, I>(
  schema: S,
  select: (decoded: S["Type"]) => I,
): StandardSchemaV1<Partial<RouteInput>, I> => {
  const standard = Schema.toStandardSchemaV1(schema)["~standard"]
  return {
    "~standard": {
      version: 1,
      vendor: standard.vendor,
      validate: async (value) => {
        const result = await standard.validate(value)
        return result.issues === undefined ? { value: select(result.value) } : result
      },
    },
  }
}
