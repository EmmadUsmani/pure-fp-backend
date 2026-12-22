import { defineRequest } from "@pure-fp-backend/framework"
import type { OrderId } from "../brand.ts"

/** The signals the checkout waits for. */
export type CheckoutSignal = "payment.authorized" | "order.cancelled"

/**
 * Makes sure the durable checkout of the order is running. Idempotent: the adapter creates the instance
 * `checkout:<orderId>` once, however often the request is repeated.
 */
export const StartCheckout = defineRequest<{ readonly orderId: OrderId }, never, { readonly workflowId: string }>()(
  "checkout/Start",
)

/** Tells the order's running checkout that something happened. A signal for a checkout that does not exist is dropped. */
export const SignalCheckout = defineRequest<
  { readonly orderId: OrderId; readonly signal: CheckoutSignal; readonly payload: unknown },
  never,
  void
>()("checkout/Signal")

/** One step a workflow instance recorded; a parallel step lists the types of the requests it ran together. */
export type InspectedStep = {
  readonly path: string
  readonly type: string
  readonly items?: readonly string[]
}

/** What an operator can see of a workflow instance without reading its payloads. */
export type InspectedWorkflow = {
  readonly workflowId: string
  readonly name: string
  readonly status: "running" | "waiting" | "completed" | "failed"
  /** The signals a parked instance is waiting for. */
  readonly waitingForSignals?: readonly string[]
  readonly output?: unknown
  readonly error?: string
  readonly historyLength: number
  readonly steps: readonly InspectedStep[]
}

export type WorkflowNotFound = { readonly tag: "WorkflowNotFound" }

/** Reads the status and the recorded steps of a durable workflow instance. */
export const InspectWorkflow = defineRequest<{ readonly workflowId: string }, WorkflowNotFound, InspectedWorkflow>()(
  "workflows/Inspect",
)
