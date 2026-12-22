import { ok } from "@pure-fp-backend/framework"
import type { OrderId } from "../../core/brand.ts"
import { checkout, SignalCheckout, StartCheckout } from "../../core/checkout/index.ts"
import { combineHandlers, handler, type Handlers } from "../../app/runtime/handler.ts"
import type { WorkflowStore } from "../../app/runtime/workflowStore.ts"

/** The one checkout instance an order ever has. */
export const checkoutWorkflowId = (orderId: OrderId): string => `checkout:${orderId}`

/**
 * Starts and signals the durable checkout of an order through a workflow store. A worker that shares the
 * store picks the instance up; this process never runs it.
 */
export const checkoutHandlers = (store: WorkflowStore): Handlers =>
  combineHandlers(
    handler(StartCheckout, async ({ orderId }) => {
      const workflowId = checkoutWorkflowId(orderId)
      await store.create({ id: workflowId, name: checkout.name, version: checkout.version, input: { orderId } })
      return ok({ workflowId })
    }),
    handler(SignalCheckout, async ({ orderId, signal, payload }) => {
      await store.deliverSignal(checkoutWorkflowId(orderId), signal, payload)
      return ok(undefined)
    }),
  )
