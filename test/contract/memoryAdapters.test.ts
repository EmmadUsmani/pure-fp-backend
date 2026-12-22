import { describe } from "vitest"
import { memoryOrderStore, memoryStockStore } from "../../adapters/memory/index.ts"
import { orderStoreContract } from "./orderStoreContract.ts"
import { stockStoreContract } from "./stockStoreContract.ts"

describe("memory adapters", () => {
  orderStoreContract(() => {
    const store = memoryOrderStore()
    return { handlers: store.handlers, events: async () => store.savedEvents() }
  })

  stockStoreContract(() => {
    const store = memoryStockStore()
    return { handlers: store.handlers, events: async () => store.savedEvents() }
  })
})
