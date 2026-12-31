import { nonEmptyId, nonNegativeInt, type Brand } from "@pure-fp-backend/framework"

export type OrderId = Brand<string, "OrderId">
export type Sku = Brand<string, "Sku">
export type HoldId = Brand<string, "HoldId">
export type ChargeId = Brand<string, "ChargeId">
export type ShipmentId = Brand<string, "ShipmentId">

export const OrderId = nonEmptyId("OrderId")
export const Sku = nonEmptyId("Sku")
export const HoldId = nonEmptyId("HoldId")
export const ChargeId = nonEmptyId("ChargeId")
export const ShipmentId = nonEmptyId("ShipmentId")

/** Money as an integer number of cents; never a float. */
export type Cents = Brand<number, "Cents">
/** A count of units; a non-negative integer. */
export type Quantity = Brand<number, "Quantity">

export const Cents = nonNegativeInt("Cents")
export const Quantity = nonNegativeInt("Quantity")
