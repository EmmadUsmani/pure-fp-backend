import { defineRequest } from "@pure-fp-backend/framework"
import type { OrderId } from "../brand.ts"
import type { VersionConflict } from "../storage.ts"
import type { Order, OrderEvent } from "./types.ts"

/** Loads the current order; `version` is 0 when it does not exist yet. */
export const LoadOrder = defineRequest<
  { readonly orderId: OrderId },
  never,
  { readonly order: Order | undefined; readonly version: number }
>()("orders/Load")

/** Stores the new state if the stored version is still `expectedVersion`; the events are kept for a later outbox. */
export const SaveOrder = defineRequest<
  { readonly order: Order; readonly expectedVersion: number; readonly events: readonly OrderEvent[] },
  VersionConflict,
  { readonly version: number }
>()("orders/Save")
