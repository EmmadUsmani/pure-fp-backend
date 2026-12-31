import { ok } from "@pure-fp-backend/framework"
import type { OrderId } from "../../shared/brand.pure.ts"
import { checkout } from "./workflows.pure.ts"
import { SignalCheckout, StartCheckout } from "./requests.pure.ts"
import { combineHandlers, handler, type Handlers, type WorkflowStore } from "@pure-fp-backend/framework/runtime"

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
