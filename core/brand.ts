import { err, ok, type Result } from "./result.ts"

declare const brand: unique symbol

/** A `T` that has passed validation for `B`. Only the constructors below produce one. */
export type Brand<T, B extends string> = T & { readonly [brand]: B }

export type InvalidValue = { readonly tag: "InvalidValue"; readonly kind: string; readonly value: unknown }

const invalid = (kind: string, value: unknown): Result<InvalidValue, never> =>
  err({ tag: "InvalidValue", kind, value })

const nonEmptyId =
  <B extends string>(kind: B) =>
  (value: string): Result<InvalidValue, Brand<string, B>> =>
    value.length > 0 ? ok(value as Brand<string, B>) : invalid(kind, value)

export type OrderId = Brand<string, "OrderId">
export type Sku = Brand<string, "Sku">
export type HoldId = Brand<string, "HoldId">
export type ChargeId = Brand<string, "ChargeId">
export type ShipmentId = Brand<string, "ShipmentId">
export type IdempotencyKey = Brand<string, "IdempotencyKey">

export const OrderId = nonEmptyId("OrderId")
export const Sku = nonEmptyId("Sku")
export const HoldId = nonEmptyId("HoldId")
export const ChargeId = nonEmptyId("ChargeId")
export const ShipmentId = nonEmptyId("ShipmentId")
export const IdempotencyKey = nonEmptyId("IdempotencyKey")

/** Money as an integer number of cents; never a float. */
export type Cents = Brand<number, "Cents">
/** A count of units; a non-negative integer. */
export type Quantity = Brand<number, "Quantity">

const nonNegativeInt =
  <B extends string>(kind: B) =>
  (value: number): Result<InvalidValue, Brand<number, B>> =>
    Number.isSafeInteger(value) && value >= 0 ? ok(value as Brand<number, B>) : invalid(kind, value)

export const Cents = nonNegativeInt("Cents")
export const Quantity = nonNegativeInt("Quantity")
