import { defineRequest } from "@pure-fp-backend/framework"
import type { Sku } from "../../shared/brand.pure.ts"
import type { VersionConflict } from "../../shared/storage.pure.ts"
import type { InventoryEvent, StockItem } from "./types.pure.ts"

/** Loads the stock of one SKU; an empty item at version 0 when it has never been stored. */
export const LoadStock = defineRequest<
  { readonly sku: Sku },
  never,
  { readonly item: StockItem; readonly version: number }
>()("inventory/Load")

/** Stores the new state if the stored version is still `expectedVersion`; the events are kept for a later outbox. */
export const SaveStock = defineRequest<
  { readonly item: StockItem; readonly expectedVersion: number; readonly events: readonly InventoryEvent[] },
  VersionConflict,
  { readonly version: number }
>()("inventory/Save")
