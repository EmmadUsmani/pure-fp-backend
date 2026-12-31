import {
  all,
  awaitAny,
  call,
  compensateWith,
  defineWorkflow,
  err,
  NewId,
  Now,
  ok,
  retryUntilOk,
  saga,
  type InvalidValue,
  type Request,
  type Result,
  type Unavailable,
} from "@pure-fp-backend/framework"
import { OrderId, type ChargeId } from "../../shared/brand.pure.ts"
import { commitStock, reserveStock, type ReservedHold } from "../inventory/index.pure.ts"
import {
  handleOrderCommand,
  LoadOrder,
  type CancelReason,
  type NonEmptyArray,
  type Order,
  type OrderError,
  type OrderLine,
  type TooMuchContention,
} from "../orders/index.pure.ts"
import { SignalCheckout, StartCheckout } from "./requests.pure.ts"
import { CapturePayment, VoidAuthorization, type PaymentDeclined } from "../payments/index.pure.ts"

export type CheckoutInput = { readonly orderId: OrderId }
export type CheckoutOutput = { readonly orderId: OrderId; readonly chargeId: ChargeId }

export type CheckoutError =
  | { readonly tag: "NotPending"; readonly status: Order["status"] }
  | { readonly tag: "OutOfStock" }
  | { readonly tag: "PaymentTimeout" }
  | { readonly tag: "CancelledByCustomer" }
  | { readonly tag: "InvalidAuthorization" }
  | PaymentDeclined
  /** The capture got no answer. The authorization was voided, which refunds any charge the provider made, before the order was cancelled. */
  | Unavailable
  | OrderError

type CommandResult = Result<OrderError | Unavailable | TooMuchContention, Order>

type Checkout<A> = Generator<Request, Result<CheckoutError, A>, unknown>

const PAYMENT_WINDOW_MILLIS = 30 * 60 * 1_000

const isTransient = <E extends { readonly tag: string }>(
  error: E,
): error is Extract<E, Unavailable | TooMuchContention> => error.tag === "Unavailable" || error.tag === "TooMuchContention"

/** A storage step of this workflow: a blip is retried with backoff instead of aborting the saga. */
const durably = <E extends { readonly tag: string }, A>(step: () => Generator<Request, Result<E, A>, unknown>) =>
  retryUntilOk(step, isTransient)

const nonEmpty = <A>(items: readonly A[]): NonEmptyArray<A> | undefined => {
  const [head, ...tail] = items
  return head === undefined ? undefined : [head, ...tail]
}

const authorizationIdOf = (payload: unknown): string | undefined =>
  typeof payload === "object" &&
  payload !== null &&
  "authorizationId" in payload &&
  typeof payload.authorizationId === "string" &&
  payload.authorizationId.length > 0
    ? payload.authorizationId
    : undefined

/** Cancels the order and fails with `error`. The cancel is best effort: the order may already be cancelled. */
function* abort(orderId: OrderId, reason: CancelReason, error: CheckoutError): Checkout<never> {
  yield* durably(() => handleOrderCommand(orderId, { type: "CancelOrder", reason }))
  return err(error)
}

function* awaitAuthorization(orderId: OrderId): Checkout<string> {
  const now = yield* durably(() => call(Now.make()))
  if (!now.ok) return now
  const signal = yield* durably(() =>
    awaitAny(["payment.authorized", "order.cancelled"], {
      deadlineEpochMillis: now.value.epochMillis + PAYMENT_WINDOW_MILLIS,
    }),
  )
  if (!signal.ok) return yield* abort(orderId, "paymentTimeout", { tag: "PaymentTimeout" })
  if (signal.value.signal === "order.cancelled") {
    return yield* abort(orderId, "customer", { tag: "CancelledByCustomer" })
  }
  const authorizationId = authorizationIdOf(signal.value.payload)
  return authorizationId === undefined
    ? yield* abort(orderId, "paymentFailed", { tag: "InvalidAuthorization" })
    : ok(authorizationId)
}

/** Refunds whatever was charged against the authorization and voids it; the provider ignores an authorization with nothing to void. */
const voidAuthorization = (authorizationId: string) => call(VoidAuthorization.make({ authorizationId }))

function* capture(order: Order, authorizationId: string, holds: NonEmptyArray<ReservedHold>): Checkout<CheckoutOutput> {
  const captured = yield* call(CapturePayment.make({ orderId: order.id, authorizationId, amountCents: order.totalCents, holds }))
  // Only a decline proves nothing was charged: a capture with no answer may have charged, so it is undone like one that succeeded.
  const noAnswer = !captured.ok && captured.error.tag === "Unavailable"
  if (captured.ok || noAnswer) yield* compensateWith(() => voidAuthorization(authorizationId))
  if (!captured.ok) {
    if (noAnswer) yield* durably(() => voidAuthorization(authorizationId))
    return yield* abort(order.id, "paymentFailed", captured.error)
  }
  const { chargeId } = captured.value

  const paid = yield* durably(() => handleOrderCommand(order.id, { type: "MarkPaid", chargeId }))
  if (!paid.ok) return yield* abort(order.id, "paymentFailed", paid.error)

  // Past the point of no return: the charge stands, so a hold that cannot be committed is not undone.
  yield* all(holds.map((hold) => durably(() => commitStock(hold))))
  return ok({ orderId: order.id, chargeId })
}

function* reserveAndPay(order: Order): Checkout<CheckoutOutput> {
  const reservations = yield* all(order.lines.map((line) => durably(() => reserveStock(order.id, line))))
  if (reservations.some((reservation) => !reservation.ok)) return yield* abort(order.id, "outOfStock", { tag: "OutOfStock" })
  const holds = nonEmpty(reservations.flatMap((reservation) => (reservation.ok ? [reservation.value] : [])))
  if (holds === undefined) return err({ tag: "EmptyOrder" })

  const [first, ...rest] = holds
  const marked = yield* durably(() =>
    handleOrderCommand(order.id, { type: "MarkReserved", holdIds: [first.holdId, ...rest.map((hold) => hold.holdId)] }),
  )
  if (!marked.ok) return marked

  const authorizationId = yield* awaitAuthorization(order.id)
  return authorizationId.ok ? yield* capture(order, authorizationId.value, holds) : authorizationId
}

function* checkoutSteps(input: CheckoutInput): Checkout<CheckoutOutput> {
  const loaded = yield* durably(() => call(LoadOrder.make({ orderId: input.orderId })))
  if (!loaded.ok) return loaded
  const { order } = loaded.value
  if (order === undefined) return err({ tag: "OrderNotFound" })
  if (order.status !== "pending") return err({ tag: "NotPending", status: order.status })
  return yield* reserveAndPay(order)
}

/**
 * Takes a pending order to paid: reserve every line in parallel, wait up to 30 minutes for the payment to be
 * authorized (or the customer to cancel), capture it, then mark the order paid and commit the holds.
 * Any failure cancels the order, and the enclosing `saga` releases the holds and voids the authorization, which refunds any charge.
 * Every storage step retries on a transient error, so a blip never aborts the saga half-way.
 */
export const checkout = defineWorkflow(
  { name: "checkout", durability: "durable" },
  (input: CheckoutInput): Checkout<CheckoutOutput> => saga(checkoutSteps(input)),
)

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

/** The payment provider says the customer approved the payment: wakes the order's checkout, which then captures it. */
export const paymentAuthorized = defineWorkflow(
  { name: "payments.authorized" },
  (input: { readonly orderId: OrderId; readonly authorizationId: string }) =>
    call(
      SignalCheckout.make({
        orderId: input.orderId,
        signal: "payment.authorized",
        payload: { authorizationId: input.authorizationId },
      }),
    ),
)
