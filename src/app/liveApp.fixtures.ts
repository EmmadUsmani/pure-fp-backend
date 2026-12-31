import { memoryLiveEvents, createLiveHub, liveRoute, type LiveHubOptions } from "../modules/live/index.ts"
import { memoryOrderStore } from "../modules/orders/index.ts"
import { memoryStockStore } from "../modules/inventory/index.ts"
import { memoryWorkflowStore } from "@pure-fp-backend/framework/workflow-store/memory"
import { checkoutHandlers } from "../modules/checkout/index.ts"
import { createApp, type ListeningServer } from "@pure-fp-backend/framework/http"
import { liveOperations } from "./liveOperations.ts"
import { combineHandlers, inspectHandlers } from "@pure-fp-backend/framework/runtime"
import { routes } from "./http/routes.ts"

/** A WebSocket client that keeps every message it receives. */
export type Client = {
  send(message: unknown): void
  /** The next message the server sends, parsed. */
  next(): Promise<Record<string, unknown>>
  /** The messages received so far that `next` has not returned. */
  unread(): readonly Record<string, unknown>[]
  close(): Promise<void>
}

const timeout = 2_000

export const connect = (url: string): Promise<Client> =>
  new Promise((resolve, reject) => {
    const socket = new WebSocket(url)
    const received: Record<string, unknown>[] = []
    const waiting: ((message: Record<string, unknown>) => void)[] = []
    socket.addEventListener("message", ({ data }) => {
      const message = JSON.parse(String(data)) as Record<string, unknown>
      const waiter = waiting.shift()
      if (waiter === undefined) received.push(message)
      else waiter(message)
    })
    socket.addEventListener("error", () => reject(new Error(`could not connect to ${url}`)))
    socket.addEventListener("open", () =>
      resolve({
        send: (message) => socket.send(JSON.stringify(message)),
        next: () =>
          new Promise((resolveNext, rejectNext) => {
            const ready = received.shift()
            if (ready !== undefined) return resolveNext(ready)
            const timer = setTimeout(() => rejectNext(new Error("no message arrived")), timeout)
            waiting.push((message) => {
              clearTimeout(timer)
              resolveNext(message)
            })
          }),
        unread: () => [...received],
        close: () =>
          socket.readyState === WebSocket.CLOSED
            ? Promise.resolve()
            : new Promise((resolveClose) => {
                socket.addEventListener("close", () => resolveClose())
                socket.close()
              }),
      }),
    )
  })

export const lines = [
  { sku: "sku-a", quantity: 2, unitPriceCents: 500 },
  { sku: "sku-b", quantity: 1, unitPriceCents: 250 },
]

/** Waits for a condition that a server-side fiber brings about a moment after the client acted. */
export const eventually = async (check: () => Promise<boolean>): Promise<void> => {
  const deadline = Date.now() + timeout
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error("the condition did not become true")
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

export const quietFor = (milliseconds: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, milliseconds))

/** The whole application on in-memory adapters, with the live hub wired the way the web role wires it. */
export const liveApp = async ({ wrapLoad = (load) => load }: { readonly wrapLoad?: (load: LiveHubOptions["loadOrder"]) => LiveHubOptions["loadOrder"] } = {}) => {
  const orders = memoryOrderStore()
  const workflows = memoryWorkflowStore()
  const live = memoryLiveEvents()
  const handlers = live.observe(
    combineHandlers(orders.handlers, memoryStockStore().handlers, checkoutHandlers(workflows), inspectHandlers(workflows)),
  )
  const operations = liveOperations({ handlers })
  const hub = await createLiveHub({ events: live.source, ...operations, loadOrder: wrapLoad(operations.loadOrder) })
  const server: ListeningServer = await createApp(routes, { handlers, sockets: [liveRoute(hub)] }).listen(0)
  const http = `http://127.0.0.1:${server.port}`
  const request = async (method: string, path: string, body?: unknown) =>
    fetch(`${http}${path}`, {
      method,
      ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    })
  return {
    live,
    orders,
    hub,
    request,
    url: `ws://127.0.0.1:${server.port}/orders/live`,
    placeOrder: async () => ((await (await request("POST", "/orders", { lines })).json()) as { readonly id: string }).id,
    stop: async () => {
      await server.close()
      await hub.close()
    },
  }
}

/** A promise that settles when `open` is called, to hold a step of the shell until the test says so. */
export const gate = () => {
  const state: { open: () => void } = { open: () => undefined }
  const opened = new Promise<void>((resolve) => {
    state.open = resolve
  })
  return { opened, open: () => state.open() }
}
