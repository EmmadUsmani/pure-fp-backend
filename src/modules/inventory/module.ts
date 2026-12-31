import { defineModule } from "@pure-fp-backend/framework/module"
import { dbStockStore } from "./db.ts"
import { memoryStockStore } from "./memory.ts"
import { seedItem } from "./seed.pure.ts"

export const inventoryModule = defineModule({
  name: "inventory",
  workflows: [seedItem],
  handlers: { memory: () => memoryStockStore().handlers, db: ({ database }) => dbStockStore(database) },
})
