import { err, ok, type Result } from "@pure-fp-backend/framework"
import { OrderId } from "../../shared/brand.pure.ts"
import type { CancelReason, Order, OrderEvent } from "../orders/index.pure.ts"

export type ClientMessage =
  | { readonly type: "subscribe"; readonly orderId: OrderId }
  | { readonly type: "unsubscribe"; readonly orderId: OrderId }
  | { readonly type: "cancel"; readonly orderId: OrderId; readonly reason: CancelReason }

/** The order as stored at `version`: the optimistic-concurrency counter that every saved change bumps. */
export type SnapshotMessage = {
  readonly type: "snapshot"
  readonly orderId: OrderId
  readonly order: Order
  readonly version: number
}

/** An event of the order, with the version the order had once it was applied. */
export type EventMessage = {
  readonly type: "event"
  readonly orderId: OrderId
  readonly event: OrderEvent
  readonly version: number
}

export type ErrorMessage = {
  readonly type: "error"
  /** `InvalidMessage` for a frame that does not parse; otherwise the tag of the domain or infrastructure failure. */
  readonly code: string
  readonly message: string
  readonly orderId?: OrderId
}

export type ServerMessage = SnapshotMessage | EventMessage | ErrorMessage

export type InvalidMessage = { readonly tag: "InvalidMessage"; readonly message: string }

const invalid = (message: string): Result<InvalidMessage, never> => err({ tag: "InvalidMessage", message })

const cancelReasons: readonly string[] = ["customer", "outOfStock", "paymentFailed", "paymentTimeout"] satisfies readonly CancelReason[]

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const parseJson = (text: string): Result<InvalidMessage, unknown> => {
  try {
    return ok(JSON.parse(text) as unknown)
  } catch {
    return invalid("The frame is not valid JSON.")
  }
}

const parseOrderId = (value: unknown): Result<InvalidMessage, OrderId> => {
  if (typeof value !== "string") return invalid("`orderId` must be a string.")
  const orderId = OrderId(value)
  return orderId.ok ? orderId : invalid("`orderId` must not be empty.")
}

const parseCancel = (orderId: OrderId, reason: unknown): Result<InvalidMessage, ClientMessage> =>
  typeof reason === "string" && cancelReasons.includes(reason)
    ? ok({ type: "cancel", orderId, reason: reason as CancelReason })
    : invalid(`\`reason\` must be one of ${cancelReasons.join(", ")}.`)

/** Decodes one text frame sent by a client. */
export const parseClientMessage = (text: string): Result<InvalidMessage, ClientMessage> => {
  const parsed = parseJson(text)
  if (!parsed.ok) return parsed
  const frame = parsed.value
  if (!isRecord(frame)) return invalid("The frame must be a JSON object.")
  const orderId = parseOrderId(frame["orderId"])
  if (!orderId.ok) return orderId
  switch (frame["type"]) {
    case "subscribe":
      return ok({ type: "subscribe", orderId: orderId.value })
    case "unsubscribe":
      return ok({ type: "unsubscribe", orderId: orderId.value })
    case "cancel":
      return parseCancel(orderId.value, frame["reason"])
    default:
      return invalid("`type` must be subscribe, unsubscribe or cancel.")
  }
}

export const errorMessage = (code: string, message: string, orderId?: OrderId): ErrorMessage =>
  orderId === undefined ? { type: "error", code, message } : { type: "error", code, message, orderId }
