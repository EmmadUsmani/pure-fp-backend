import { afterEach, describe, expect, it } from "vitest"
import { parseConfig, startApp } from "../../../app/roles/index.ts"
import { connect, type Client } from "../live/fixtures.ts"
import { lines, waitFor } from "./support.ts"

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

/** The whole application in memory, as `pnpm start` runs it: HTTP, the worker and the socket in one process. */
const start = async () => {
  const config = parseConfig([], { PORT: "0", MCP_PORT: "0", PFB_SEED_STOCK: "sku-a=5,sku-b=5" })
  if (!config.ok) throw new Error(config.error)
  const app = await startApp(config.value)
  cleanups.push(() => app.stop())
  const base = `http://127.0.0.1:${app.webPort}`
  const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: "POST", body: JSON.stringify(body) })
  return {
    post,
    place: async (): Promise<string> => ((await (await post("/orders", { lines })).json()) as { readonly id: string }).id,
    status: async (id: string): Promise<string> => ((await (await fetch(`${base}/orders/${id}`)).json()) as { readonly status: string }).status,
    open: async (): Promise<Client> => {
      const client = await connect(`ws://127.0.0.1:${app.webPort}/orders/live`)
      cleanups.push(() => client.close())
      return client
    },
  }
}

/** Subscribes and returns the snapshot's version: the in-process worker may have reserved the order already. */
const subscribe = async (client: Client, orderId: string): Promise<number> => {
  client.send({ type: "subscribe", orderId })
  const snapshot = await client.next()
  expect(snapshot).toMatchObject({ type: "snapshot", orderId })
  return snapshot["version"] as number
}

describe("the live socket of the web role, in memory", () => {
  it("sends the snapshot, then each change of a placed and paid order, once and in order, at the versions the store gave them", async () => {
    const { open, place, post, status } = await start()
    const id = await place()
    const client = await open()
    const snapshotVersion = await subscribe(client, id)

    await post("/payments/webhook", { orderId: id, authorizationId: "auth-1" })

    // placed is version 1, reserved 2, paid 3: whatever the snapshot already held is not sent again.
    const expected = [
      { type: "OrderReserved", version: 2 },
      { type: "OrderPaid", version: 3 },
    ].filter(({ version }) => version > snapshotVersion)
    for (const { type, version } of expected) {
      expect(await client.next()).toMatchObject({ type: "event", orderId: id, version, event: { type } })
    }
    expect(await waitFor(async () => ((await status(id)) === "paid" ? true : undefined))).toBe(true)
    expect(client.unread()).toEqual([])
  })

  it("cancels an order that a socket asks to cancel, and tells every socket that follows it", async () => {
    const { open, place, status } = await start()
    const id = await place()
    const [asking, watching] = [await open(), await open()]
    const askingVersion = await subscribe(asking, id)
    const watchingVersion = await subscribe(watching, id)
    // Cancel from the reserved order, so the versions are known whatever the worker's timing.
    if (askingVersion === 1) expect(await asking.next()).toMatchObject({ type: "event", version: 2, event: { type: "OrderReserved" } })
    if (watchingVersion === 1) expect(await watching.next()).toMatchObject({ type: "event", version: 2, event: { type: "OrderReserved" } })

    asking.send({ type: "cancel", orderId: id, reason: "customer" })

    for (const client of [asking, watching]) {
      expect(await client.next()).toMatchObject({ type: "event", orderId: id, version: 3, event: { type: "OrderCancelled", reason: "customer" } })
    }
    expect(await status(id)).toBe("cancelled")
  })

  it("answers a snapshot request for an order nobody placed with an error and keeps the socket open", async () => {
    const { open, place } = await start()
    const client = await open()

    client.send({ type: "subscribe", orderId: "nobody" })
    expect(await client.next()).toMatchObject({ type: "error", code: "OrderNotFound", orderId: "nobody" })

    expect(await subscribe(client, await place())).toBeGreaterThanOrEqual(1)
  })
})
