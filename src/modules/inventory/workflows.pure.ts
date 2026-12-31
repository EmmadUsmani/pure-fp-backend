import {
  call,
  compensateWith,
  err,
  ok,
  type Brand,
  type InvalidValue,
  type Request,
  type Result,
  type Unavailable,
} from "@pure-fp-backend/framework"
import { HoldId, type OrderId, type Sku } from "../../shared/brand.pure.ts"
import { type OrderLine, type TooMuchContention } from "../orders/index.pure.ts"
import { decide } from "./decide.pure.ts"
import { evolve } from "./evolve.pure.ts"
import { LoadStock, SaveStock } from "./requests.pure.ts"
import type { Command, Hold, InventoryError, StockItem } from "./types.pure.ts"

/** A hold together with the SKU whose stock it sits in: everything `Release` and `Commit` need to find it. */
export type StockHold = Hold & { readonly sku: Sku }

/**
 * Proof that a hold was taken: only `reserveStock` produces one. Payment capture demands these, so "reserve
 * before capture" is a type-level rule.
 */
export type ReservedHold = Brand<StockHold, "ReservedHold">

type StockResult = Result<InventoryError | Unavailable | TooMuchContention, StockItem>

const maxAttempts = 3

function* attempt(sku: Sku, command: Command, attemptsLeft: number): Generator<Request, StockResult, unknown> {
  const loaded = yield* call(LoadStock.make({ sku }))
  if (!loaded.ok) return loaded
  const { item, version } = loaded.value

  const decision = decide(item, command)
  if (!decision.ok) return decision
  const events = decision.value
  if (events.length === 0) return ok(item)

  const next = events.reduce(evolve, item)
  const saved = yield* call(SaveStock.make({ item: next, expectedVersion: version, events }))
  if (saved.ok) return ok(next)
  if (saved.error.tag === "Unavailable") return err(saved.error)
  return attemptsLeft > 1 ? yield* attempt(sku, command, attemptsLeft - 1) : err({ tag: "TooMuchContention" })
}

/**
 * Loads the stock of `sku`, decides, and saves with optimistic concurrency. A lost race reloads and decides
 * again, up to three attempts. A command that is already in effect saves nothing and returns the stock as loaded.
 */
export const handleStockCommand = (sku: Sku, command: Command): Generator<Request, StockResult, unknown> =>
  attempt(sku, command, maxAttempts)

export type ReserveStockError = InventoryError | Unavailable | TooMuchContention | InvalidValue

/**
 * Holds `line.quantity` units for the order under the deterministic id `${orderId}:${sku}`, so a retry or a
 * replay asks for the same hold. Registers the release with the enclosing `saga`, also when the outcome is
 * unknown (`Unavailable`, `TooMuchContention`): releasing a hold that was never taken is a safe no-op.
 */
export function* reserveStock(
  orderId: OrderId,
  line: OrderLine,
): Generator<Request, Result<ReserveStockError, ReservedHold>, unknown> {
  const holdId = HoldId(`${orderId}:${line.sku}`)
  if (!holdId.ok) return holdId
  const hold: StockHold = { holdId: holdId.value, orderId, quantity: line.quantity, sku: line.sku }

  const reserved = yield* handleStockCommand(line.sku, { type: "Reserve", holdId: hold.holdId, orderId, quantity: line.quantity })
  if (reserved.ok || reserved.error.tag === "Unavailable" || reserved.error.tag === "TooMuchContention") {
    yield* compensateWith(() => releaseStock(hold))
  }
  // The only place a `ReservedHold` is minted: the reservation just succeeded.
  return reserved.ok ? ok(hold as ReservedHold) : reserved
}

/** Gives the held units back. Releasing a hold that was never taken, or is already released, succeeds. */
export const releaseStock = (hold: StockHold): Generator<Request, StockResult, unknown> =>
  handleStockCommand(hold.sku, { type: "Release", holdId: hold.holdId })

/** The order was paid: the held units leave the warehouse. Committing a committed hold succeeds. */
export const commitStock = (hold: ReservedHold): Generator<Request, StockResult, unknown> =>
  handleStockCommand(hold.sku, { type: "Commit", holdId: hold.holdId })
