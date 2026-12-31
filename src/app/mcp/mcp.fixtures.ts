import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { memoryOrderStore } from "../../modules/orders/index.ts"
import { memoryStockStore } from "../../modules/inventory/index.ts"
import { memoryWorkflowStore } from "@pure-fp-backend/framework/workflow-store/memory"
import { checkoutHandlers } from "../../modules/checkout/index.ts"
import { createMcpServer, type Authorizer } from "@pure-fp-backend/framework/mcp"
import { combineHandlers, inspectHandlers } from "@pure-fp-backend/framework/runtime"
import { tools } from "./tools.ts"

export const handlersOn = () => {
  const orders = memoryOrderStore()
  const workflows = memoryWorkflowStore()
  const handlers = combineHandlers(orders.handlers, memoryStockStore().handlers, checkoutHandlers(workflows), inspectHandlers(workflows))
  return { orders, workflows, handlers }
}

/** The example app's MCP server on in-memory adapters, with an SDK client connected to it. */
export const connect = async ({ authorize = () => true }: { readonly authorize?: Authorizer } = {}) => {
  const backend = handlersOn()
  const server = createMcpServer({ tools, handlers: backend.handlers, authorize })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: "test-client", version: "0.0.0" })
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
  return { ...backend, client, close: () => client.close() }
}

export const lines = [
  { sku: "sku-a", quantity: 2, unitPriceCents: 500 },
  { sku: "sku-b", quantity: 1, unitPriceCents: 250 },
]

export type CalledTool = { readonly isError?: boolean; readonly structuredContent?: Record<string, unknown>; readonly content: readonly { readonly type: string; readonly text?: string }[] }
