import { isNotNull, isNull } from "drizzle-orm"
import { afterEach, describe, expect, it } from "vitest"
import { outbox } from "@pure-fp-backend/framework/adapters/pg"
import { stockItems } from "../../../adapters/pg/schema/index.ts"
import { query } from "@pure-fp-backend/framework/db"
import { parseConfig, startApp, type RunningApp } from "../../../app/roles/index.ts"
import { client, waitFor } from "../../app/roles/support.ts"
import { databaseUrl, useAppDatabase } from "./support.ts"

const database = useAppDatabase()

const running: RunningApp[] = []
afterEach(async () => {
  await Promise.all(running.splice(0).map((app) => app.stop()))
})

const start = async (argv: readonly string[]) => {
  const config = parseConfig(argv, { DATABASE_URL: databaseUrl, PORT: "0", PFB_SEED_STOCK: "sku-a=5,sku-b=5" })
  if (!config.ok) throw new Error(config.error)
  const app = await startApp(config.value)
  running.push(app)
  return app
}


const webClient = (app: RunningApp) => {
  const base = `http://127.0.0.1:${app.webPort}`
  return client({ fetch: (request) => fetch(new Request(`${base}${new URL(request.url).pathname}`, request)) })
}

describe("roles on Postgres", () => {
  it("--role=all serves HTTP, runs the checkout and relays the outbox", async () => {
    const { place, authorize, order } = webClient(await start(["--role=all"]))

    const placed = await place()
    await authorize(placed.id)
    await waitFor(async () => ((await order(placed.id)).status === "paid" ? true : undefined))

    await waitFor(async () => {
      const unsent = await database.transaction((tx) => tx.rows(query.select().from(outbox).where(isNull(outbox.sentAt))))
      return unsent.length === 0 ? true : undefined
    })
    const sent = await database.transaction((tx) => tx.rows(query.select().from(outbox).where(isNotNull(outbox.sentAt))))
    expect(sent.map((row) => row.type)).toEqual(expect.arrayContaining(["OrderPlaced", "OrderPaid"]))
  })

  it("separate web and worker processes meet in the database: the order waits for the worker, then is paid", async () => {
    const web = webClient(await start(["--role=web"]))
    const placed = await web.place()
    await web.authorize(placed.id)
    await new Promise((resolve) => setTimeout(resolve, 700))
    expect(await web.order(placed.id)).toMatchObject({ status: "pending" })
    expect(await web.checkout(placed.id)).toMatchObject({ status: "running", steps: [] })

    await start(["--role=worker"])
    // The order turns paid a few steps before the checkout finishes (it still commits the holds), so wait for both.
    await waitFor(async () => ((await web.checkout(placed.id)).status === "completed" ? true : undefined))
    expect(await web.order(placed.id)).toMatchObject({ status: "paid" })
    expect(await web.checkout(placed.id)).toMatchObject({ status: "completed", output: { ok: true } })
  })

  it("a web process has no worker and a worker process has no web port", async () => {
    expect((await start(["--role=web"])).webPort).toBeTypeOf("number")
    expect((await start(["--role=worker"])).webPort).toBeUndefined()
    expect((await start(["--role=scheduler"])).webPort).toBeUndefined()
    expect((await start(["--role=relay"])).webPort).toBeUndefined()
  })

  it("restarting the web role does not stock the SKUs a second time", async () => {
    await (await start(["--role=web"])).stop()
    await start(["--role=web"])
    const stock = await database.transaction((tx) => tx.rows(query.select().from(stockItems).orderBy(stockItems.sku)))
    expect(stock.map((row) => row.onHand)).toEqual([5, 5])
  })
})
