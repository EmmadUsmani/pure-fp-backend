import { ok } from "@pure-fp-backend/framework"
import type { Sku } from "../../shared/brand.pure.ts"
import type { InventoryEvent, StockItem } from "./types.pure.ts"
import { emptyStock } from "./stock.pure.ts"
import { LoadStock, SaveStock } from "./requests.pure.ts"
import { combineHandlers, handler, type Handlers } from "@pure-fp-backend/framework/runtime"
import { versionedStore } from "../../shared/memoryVersionedStore.ts"

export type MemoryStockStore = {
  readonly handlers: Handlers
  snapshot(): ReadonlyMap<Sku, { readonly item: StockItem; readonly version: number }>
  savedEvents(): readonly InventoryEvent[]
}

/** `initial` items start at version 1. */
export const memoryStockStore = (initial: readonly StockItem[] = []): MemoryStockStore => {
  const store = versionedStore<Sku, StockItem>(initial.map((item) => [item.sku, item]))
  const log: InventoryEvent[] = []

  return {
    handlers: combineHandlers(
      handler(LoadStock, async ({ sku }) => {
        const stored = store.load(sku)
        return ok({ item: stored?.value ?? emptyStock(sku), version: stored?.version ?? 0 })
      }),
      handler(SaveStock, async ({ item, expectedVersion, events }) => {
        const saved = store.save(item.sku, item, expectedVersion)
        if (saved.ok) log.push(...events)
        return saved
      }),
    ),
    snapshot: () =>
      new Map([...store.entries()].map(([sku, { value, version }]) => [sku, { item: value, version }])),
    savedEvents: () => [...log],
  }
}
