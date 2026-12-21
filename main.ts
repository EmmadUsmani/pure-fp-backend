import { memoryOrderStore, memoryStockStore } from "./adapters/memory/index.ts"
import { createApp } from "./app/http/index.ts"
import { combineHandlers } from "./app/runtime/index.ts"
import { orderRoutes } from "./http/index.ts"

const app = createApp(orderRoutes, {
  handlers: combineHandlers(memoryOrderStore().handlers, memoryStockStore().handlers),
})

const server = await app.listen(Number(process.env.PORT ?? 3000))
console.log(`listening on http://localhost:${server.port}`)
