import { afterEach, describe, expect, it } from "vitest"
import { createDurableWorker, createWebApp, pgBackend } from "../../../app/roles/index.ts"
import { client, seedFor } from "../../app/roles/support.ts"
import { databaseUrl, useAppDatabase } from "./support.ts"

useAppDatabase()

const closers: (() => Promise<void>)[] = []
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()))
})

describe("the dashboard of the web role on Postgres", () => {
  it("lists the checkout of a placed order, parked on its payment, and shows its history", async () => {
    const backend = pgBackend({ databaseUrl })
    closers.push(() => backend.close())
    const app = await createWebApp(backend, { seed: seedFor("sku-a=5,sku-b=5"), dashboard: { authorize: () => true } })
    const worker = createDurableWorker(backend)
    const { place } = client(app)
    const placed = await place()
    await worker.runOnce()

    const listing = await (await app.fetch(new Request("http://localhost/dashboard?status=waiting"))).text()
    expect(listing).toContain(`>checkout:${placed.id}</a>`)
    expect(listing).toContain("signal payment.authorized | order.cancelled")

    const detail = await (await app.fetch(new Request(`http://localhost/dashboard/instances/${encodeURIComponent(`checkout:${placed.id}`)}`))).text()
    expect(detail).toContain("<strong>framework/All</strong>")
    expect(detail).toContain("Next, the workflow asks for framework/AwaitAny")
  })
})
