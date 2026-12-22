import { describe, expect, it } from "vitest"
import { localOrBearerToken } from "@pure-fp-backend/framework/dashboard"
import { createDurableWorker, createWebApp, memoryBackend, parseConfig, startApp } from "../../../app/roles/index.ts"
import { connect } from "../live/fixtures.ts"
import { client, lines, seedFor, waitFor } from "./support.ts"

const token = "dashboard-s3cret"
const bearer = { authorization: `Bearer ${token}` }

/** The web application over an in-memory backend, with the dashboard open to a caller that has the token. */
const setup = async (dashboard: Parameters<typeof createWebApp>[1] = {}) => {
  const backend = memoryBackend()
  const app = await createWebApp(backend, { seed: seedFor("sku-a=5,sku-b=5"), dashboard: { authorize: localOrBearerToken(token), ...dashboard?.dashboard } })
  const worker = createDurableWorker(backend)
  const visit = (path: string, headers: Record<string, string> = bearer) => app.fetch(new Request(`http://localhost${path}`, { headers }))
  return { app, worker, visit, ...client(app) }
}

describe("the dashboard in the web role", () => {
  it("shows the checkout of an order that was just placed, running and then parked on its payment", async () => {
    const { place, visit, worker } = await setup()
    const placed = await place()

    const before = await (await visit("/dashboard")).text()
    expect(before).toContain(`>checkout:${placed.id}</a>`)
    expect(before).toContain('<span class="chip s-running">running</span>')

    await worker.runOnce()
    const parked = await (await visit("/dashboard?status=waiting&name=checkout")).text()
    expect(parked).toContain(`>checkout:${placed.id}</a>`)
    expect(parked).toContain("signal payment.authorized | order.cancelled")
  })

  it("shows the history of that checkout as a timeline, and what replaying it says comes next", async () => {
    const { place, visit, worker } = await setup()
    const placed = await place()
    await worker.runOnce()

    const response = await visit(`/dashboard/instances/${encodeURIComponent(`checkout:${placed.id}`)}`)
    expect(response.status).toBe(200)
    const detail = await response.text()
    expect(detail).toContain("History of run 1")
    expect(detail).toContain("<strong>framework/All</strong>")
    expect(detail).toContain("Next, the workflow asks for framework/AwaitAny")
    expect(detail).toContain("Payloads are hidden")
  })

  it("serves the same data as JSON, and marks a completed checkout completed", async () => {
    const { place, visit, worker, authorize } = await setup()
    const placed = await place()
    await worker.runOnce()
    await authorize(placed.id)
    await worker.runOnce()

    const report = (await (await visit(`/dashboard/api/instances/${encodeURIComponent(`checkout:${placed.id}`)}`)).json()) as {
      readonly instance: { readonly status: string; readonly name: string }
      readonly position: { readonly tag: string }
    }
    expect(report.instance).toMatchObject({ name: "checkout", status: "completed" })
    expect(report.position.tag).toBe("done")
    const listing = (await (await visit("/dashboard/api/instances?status=completed")).json()) as { readonly instances: readonly { readonly id: string }[] }
    expect(listing.instances.map(({ id }) => id)).toContain(`checkout:${placed.id}`)
  })

  it("keeps serving the application's own routes", async () => {
    const { place, order } = await setup()
    const placed = await place()
    expect(await order(placed.id)).toMatchObject({ id: placed.id })
  })

  it("denies a request that does not come from this machine and has no token", async () => {
    const { visit } = await setup()
    expect((await visit("/dashboard", {})).status).toBe(403)
    expect((await visit("/dashboard/api/instances", { authorization: "Bearer wrong" })).status).toBe(403)
  })

  it("hides payloads unless the deployment reveals them", async () => {
    const hidden = await setup()
    const placed = await hidden.place()
    await hidden.worker.runOnce()
    const path = `/dashboard/instances/${encodeURIComponent(`checkout:${placed.id}`)}`
    expect(await (await hidden.visit(path)).text()).not.toContain("unitPriceCents")

    const revealing = await setup({ dashboard: { revealPayloads: true } })
    const other = await revealing.place()
    await revealing.worker.runOnce()
    expect(await (await revealing.visit(`/dashboard/instances/${encodeURIComponent(`checkout:${other.id}`)}`)).text()).toContain("unitPriceCents")
  })
})

describe("the dashboard of the running application, in memory", () => {
  it("is served on the web port to this machine without a token, next to the routes and the live socket", async () => {
    const config = parseConfig([], { PORT: "0", MCP_PORT: "0", PFB_SEED_STOCK: "sku-a=5,sku-b=5" })
    if (!config.ok) throw new Error(config.error)
    const running = await startApp(config.value)
    try {
      const base = `http://127.0.0.1:${running.webPort}`
      const placed = (await (await fetch(`${base}/orders`, { method: "POST", body: JSON.stringify({ lines }) })).json()) as { readonly id: string }

      const page = await waitFor(async () => {
        const response = await fetch(`${base}/dashboard`)
        const text = await response.text()
        return text.includes(`>checkout:${placed.id}</a>`) ? { response, text } : undefined
      })
      expect(page.response.status).toBe(200)
      expect(page.response.headers.get("content-type")).toBe("text/html; charset=utf-8")
      expect(page.text).toContain("Workflow instances")

      const listing = (await (await fetch(`${base}/dashboard/api/instances?idPrefix=checkout:`)).json()) as { readonly instances: readonly { readonly id: string }[] }
      expect(listing.instances.map(({ id }) => id)).toEqual([`checkout:${placed.id}`])
      expect((await fetch(`${base}/dashboard/instances/${encodeURIComponent(`checkout:${placed.id}`)}`)).status).toBe(200)
      expect((await fetch(`${base}/dashboard`, { method: "POST" })).status).toBe(405)
      expect((await fetch(`${base}/orders/${placed.id}`)).status).toBe(200)
      expect((await fetch(`${base}/nothing`)).status).toBe(404)
    } finally {
      await running.stop()
    }
  })

  it("shares its one listener with the live socket: a page and a socket open on the same port", async () => {
    const config = parseConfig([], { PORT: "0", MCP_PORT: "0", PFB_SEED_STOCK: "sku-a=5,sku-b=5" })
    if (!config.ok) throw new Error(config.error)
    const running = await startApp(config.value)
    const socket = await connect(`ws://127.0.0.1:${running.webPort}/orders/live`)
    try {
      const placed = (await (await fetch(`http://127.0.0.1:${running.webPort}/orders`, { method: "POST", body: JSON.stringify({ lines }) })).json()) as { readonly id: string }
      socket.send({ type: "subscribe", orderId: placed.id })
      expect(await socket.next()).toMatchObject({ type: "snapshot", orderId: placed.id })
      expect((await fetch(`http://127.0.0.1:${running.webPort}/dashboard`)).status).toBe(200)
      expect((await fetch(`http://127.0.0.1:${running.webPort}/orders/live`)).status).toBe(426)
    } finally {
      await socket.close()
      await running.stop()
    }
  })

  it("can be told to show payloads, with DASHBOARD_REVEAL_PAYLOADS", async () => {
    const config = parseConfig([], { PORT: "0", MCP_PORT: "0", PFB_SEED_STOCK: "sku-a=5,sku-b=5", DASHBOARD_REVEAL_PAYLOADS: "true" })
    if (!config.ok) throw new Error(config.error)
    const running = await startApp(config.value)
    try {
      const base = `http://127.0.0.1:${running.webPort}`
      const placed = (await (await fetch(`${base}/orders`, { method: "POST", body: JSON.stringify({ lines }) })).json()) as { readonly id: string }
      const detail = await waitFor(async () => {
        const text = await (await fetch(`${base}/dashboard/instances/${encodeURIComponent(`checkout:${placed.id}`)}`)).text()
        return text.includes("inventory/Save") ? text : undefined
      })
      expect(detail).not.toContain("Payloads are hidden")
      expect(detail).toContain("sku-a")
    } finally {
      await running.stop()
    }
  })
})
