import { OrderId } from "../brand.ts"
import type { InvalidValue } from "../brand.ts"
import { SignalCheckout, StartCheckout } from "../checkout/requests.ts"
import { err, ok, type Result } from "../result.ts"
import { call, defineWorkflow, NewId, type Request, type Unavailable } from "../workflow/index.ts"
import { decide } from "./decide.ts"
import { evolve } from "./evolve.ts"
import { LoadOrder, SaveOrder } from "./requests.ts"
import type { CancelReason, Command, Order, OrderError, OrderLine } from "./types.ts"

export type TooMuchContention = { readonly tag: "TooMuchContention" }

type CommandResult = Result<OrderError | Unavailable | TooMuchContention, Order>

const maxAttempts = 3

function* attempt(orderId: OrderId, command: Command, attemptsLeft: number): Generator<Request, CommandResult, unknown> {
  const loaded = yield* call(LoadOrder.make({ orderId }))
  if (!loaded.ok) return loaded
  const { order, version } = loaded.value

  const decision = decide(order, command)
  if (!decision.ok) return decision
  const events = decision.value

  const next = events.reduce(evolve, order)
  if (next === undefined) return err({ tag: "OrderNotFound" })
  if (events.length === 0) return ok(next)

  const saved = yield* call(SaveOrder.make({ order: next, expectedVersion: version, events }))
  if (saved.ok) return ok(next)
  if (saved.error.tag === "Unavailable") return err(saved.error)
  return attemptsLeft > 1 ? yield* attempt(orderId, command, attemptsLeft - 1) : err({ tag: "TooMuchContention" })
}

/**
 * Loads the order, decides, and saves with optimistic concurrency. A lost race reloads and decides again,
 * up to three attempts. A command that is already in effect saves nothing and returns the order as loaded.
 */
export const handleOrderCommand = (orderId: OrderId, command: Command): Generator<Request, CommandResult, unknown> =>
  attempt(orderId, command, maxAttempts)

export const placeOrder = defineWorkflow(
  { name: "orders.place" },
  function* (input: { readonly lines: readonly OrderLine[] }): Generator<
    Request,
    Result<OrderError | Unavailable | TooMuchContention | InvalidValue, Order>,
    unknown
  > {
    const generated = yield* call(NewId.make())
    if (!generated.ok) return generated
    const orderId = OrderId(generated.value)
    if (!orderId.ok) return orderId
    const placed = yield* handleOrderCommand(orderId.value, { type: "PlaceOrder", orderId: orderId.value, lines: input.lines })
    if (!placed.ok) return placed
    const started = yield* call(StartCheckout.make({ orderId: orderId.value }))
    return started.ok ? placed : started
  },
)

export const getOrder = defineWorkflow(
  { name: "orders.get" },
  function* (input: { readonly orderId: OrderId }): Generator<
    Request,
    Result<{ readonly tag: "OrderNotFound" } | Unavailable, Order>,
    unknown
  > {
    const loaded = yield* call(LoadOrder.make({ orderId: input.orderId }))
    if (!loaded.ok) return loaded
    return loaded.value.order === undefined ? err({ tag: "OrderNotFound" }) : ok(loaded.value.order)
  },
)

export const cancelOrder = defineWorkflow(
  { name: "orders.cancel" },
  function* (input: { readonly orderId: OrderId; readonly reason: CancelReason }): Generator<
    Request,
    CommandResult,
    unknown
  > {
    const cancelled = yield* handleOrderCommand(input.orderId, { type: "CancelOrder", reason: input.reason })
    if (!cancelled.ok) return cancelled
    const signalled = yield* call(SignalCheckout.make({ orderId: input.orderId, signal: "order.cancelled", payload: {} }))
    return signalled.ok ? cancelled : signalled
  },
)
