import { beforeAll, describe, expect, it, vi } from "vitest"
import { memoryWorkflowStore, type MemoryWorkflowStore } from "../../src/workflow-store/memory/index.ts"
import { ok } from "../../src/core/index.ts"
import { dashboardRoutes, localOrBearerToken, type InstanceReport, type SummaryView } from "../../src/dashboard/index.ts"
import { dashboardOver, get, nowMillis, populatedStore, textOf, workflows } from "./fixtures.ts"

type Listing = { readonly instances: readonly SummaryView[]; readonly nextCursor?: string }

const setup = {} as { store: MemoryWorkflowStore }
beforeAll(async () => {
  setup.store = await populatedStore()
})

const listIds = async (routes: ReturnType<typeof dashboardOver>, query: string) =>
  ((await (await get(routes, `/dashboard/api/instances${query}`))?.json()) as Listing).instances.map(({ id }) => id)

describe("the listing page", () => {
  it("lists every instance, newest first, with its status, workflow, steps and what it waits for", async () => {
    const response = await get(dashboardOver(setup.store), "/dashboard")
    expect(response?.status).toBe(200)
    expect(response?.headers.get("content-type")).toBe("text/html; charset=utf-8")
    const page = (await textOf(response)).replace(/^[\s\S]*<tbody>/, "")
    const order = ["order-lease", "legacy-1", "order-bad", "order-2/3", "order-2", "order-1"].map((id) => page.indexOf(`>${id}</a>`))
    expect(order.every((position) => position > 0)).toBe(true)
    expect([...order].sort((left, right) => left - right)).toEqual(order)
    expect(page).toContain('<span class="chip s-running">running</span>')
    expect(page).toContain('<span class="chip s-waiting">waiting</span>')
    expect(page).toContain('<span class="chip s-completed">completed</span>')
    expect(page).toContain("signal approve")
    expect(page).toContain("2026-12-21 09:06:00 UTC")
  })

  it("is one self-contained document: inline style and script, nothing fetched from elsewhere", async () => {
    const response = await get(dashboardOver(setup.store), "/dashboard")
    const page = await textOf(response)
    expect(page).not.toMatch(/<script[^>]*\ssrc=/i)
    expect(page).not.toMatch(/<link\b/i)
    expect(page).not.toMatch(/(?:src|href|action)="(?:https?:)?\/\//i)
    expect(page).not.toMatch(/url\(\s*["']?https?:/i)
    const policy = response?.headers.get("content-security-policy") ?? ""
    expect(policy).toContain("default-src 'none'")
    const nonce = /nonce="([^"]+)"/.exec(page)?.[1]
    expect(nonce).toBeDefined()
    expect(policy).toContain(`script-src 'nonce-${nonce}'`)
  })

  it("filters with a plain form and plain links, so it works without script", async () => {
    const page = await textOf(await get(dashboardOver(setup.store), "/dashboard"))
    expect(page).toContain('<form class="filters" method="get" action="/dashboard">')
    for (const status of ["running", "waiting", "completed", "failed"]) expect(page).toContain(`href="/dashboard?status=${status}"`)
    expect(page).toContain('<option value="checkout">')
    expect(page).toContain('<option value="cleanup">')
  })

  it.each([
    ["status", "?status=failed", ["legacy-1", "order-bad"]],
    ["workflow name", "?name=cleanup", ["order-2/3"]],
    ["id prefix", "?idPrefix=order-2", ["order-2/3", "order-2"]],
    ["all of them", "?status=waiting&name=checkout&idPrefix=order", ["order-2"]],
    ["a status it does not know, which is ignored", "?status=nonsense&idPrefix=legacy", ["legacy-1"]],
  ])("filters by %s", async (_what, query, expected) => {
    const routes = dashboardOver(setup.store)
    const page = await textOf(await get(routes, `/dashboard${query}`))
    const rows = page.slice(page.indexOf("<tbody>"), page.indexOf("</tbody>"))
    const listed = [...rows.matchAll(/class="mono" href="\/dashboard\/instances\/[^"]+">([^<]+)<\/a>/g)].map((match) => match[1])
    expect(listed).toEqual(expected)
    expect(await listIds(routes, query)).toEqual(expected)
  })

  it("marks the active status chip and keeps the filters in the form", async () => {
    const page = await textOf(await get(dashboardOver(setup.store), "/dashboard?status=failed&name=checkout&idPrefix=order-b"))
    expect(page).toContain('<a class="chip active" href="/dashboard?status=failed&amp;name=checkout&amp;idPrefix=order-b">failed</a>')
    expect(page).toContain('value="order-b"')
    expect(page).toContain("<option value=\"failed\" selected>")
  })

  it("says so when nothing matches", async () => {
    expect(await textOf(await get(dashboardOver(setup.store), "/dashboard?name=nothing"))).toContain("No instances match.")
  })

  describe("paging", () => {
    it("links to the older page, and back to the newest", async () => {
      const routes = dashboardOver(setup.store)
      const first = await textOf(await get(routes, "/dashboard?limit=4"))
      expect(first).not.toContain(">Newest</a>")
      const cursor = /rel="next" href="\/dashboard\?limit=4&amp;cursor=([^"]+)"/.exec(first)?.[1]
      expect(cursor).toBeDefined()
      const second = await textOf(await get(routes, `/dashboard?limit=4&cursor=${cursor}`))
      expect(second).toContain('<a href="/dashboard?limit=4">Newest</a>')
      expect(second).not.toContain('rel="next"')
      expect(second).toContain(">order-1</a>")
      expect(second).not.toContain(">order-lease</a>")
    })

    it("shows every instance exactly once across the pages of the JSON", async () => {
      const routes = dashboardOver(setup.store)
      const seen: string[] = []
      const next = async (cursor: string | undefined): Promise<void> => {
        const page = (await (await get(routes, `/dashboard/api/instances?limit=2${cursor === undefined ? "" : `&cursor=${encodeURIComponent(cursor)}`}`))?.json()) as Listing
        seen.push(...page.instances.map(({ id }) => id))
        if (page.nextCursor !== undefined) await next(page.nextCursor)
      }
      await next(undefined)
      expect(seen).toEqual(await listIds(routes, ""))
      expect(new Set(seen).size).toBe(6)
    })

    it("answers 400 for a cursor the store did not hand out, as a page and as JSON", async () => {
      const routes = dashboardOver(setup.store)
      expect((await get(routes, "/dashboard?cursor=garbage"))?.status).toBe(400)
      const json = await get(routes, "/dashboard/api/instances?cursor=garbage")
      expect(json?.status).toBe(400)
      expect(await json?.json()).toEqual({ error: "InvalidCursor" })
    })

    it("bounds the limit and falls back to the default for one it cannot read", async () => {
      const routes = dashboardOver(setup.store)
      expect(await listIds(routes, "?limit=0")).toHaveLength(6)
      expect(await listIds(routes, "?limit=banana")).toHaveLength(6)
      expect(await listIds(routes, "?limit=1")).toHaveLength(1)
    })
  })

  describe("the failed instances section", () => {
    it("lists each failed instance with the kind of failure and what it means, nonDeterminism first among equals by recency", async () => {
      const page = await textOf(await get(dashboardOver(setup.store), "/dashboard"))
      const section = page.slice(page.indexOf('<section class="panel failed"'), page.indexOf("</section>", page.indexOf('<section class="panel failed"')))
      expect(section).toContain("Failed instances (2)")
      expect(section).toContain('<span class="chip k-nonDeterminism">nonDeterminism</span>')
      expect(section).toContain("no longer yields the requests this instance recorded")
      expect(section).toContain('<span class="chip k-unregisteredWorkflow">unregisteredWorkflow</span>')
      expect(section).toContain(">order-bad</a>")
      expect(section).toContain(">legacy-1</a>")
      expect(section).not.toContain(">order-1</a>")
    })

    it("says so when there are none", async () => {
      const page = await textOf(await get(dashboardOver(memoryWorkflowStore()), "/dashboard"))
      expect(page).toContain("None: no instance has failed.")
      expect(page).toContain("No instances match.")
    })

    it("does not show the recorded error text unless payloads are revealed", async () => {
      const hidden = await textOf(await get(dashboardOver(setup.store), "/dashboard"))
      expect(hidden).not.toContain("workflow yielded")
      const revealed = await textOf(await get(dashboardOver(setup.store, { revealPayloads: true }), "/dashboard"))
      expect(revealed).toContain("non-determinism at step 0: history recorded test/Refund, workflow yielded test/Charge")
    })
  })
})

describe("the JSON listing", () => {
  it("has the shape of an instance summary, with failures classified", async () => {
    const listing = (await (await get(dashboardOver(setup.store), "/dashboard/api/instances"))?.json()) as Listing
    expect(listing).not.toHaveProperty("nextCursor")
    expect(listing.instances[0]).toEqual({
      id: "order-lease",
      name: "checkout",
      version: 1,
      status: "running",
      runNumber: 1,
      updatedAtEpochMillis: Date.UTC(2026, 11, 21, 9, 6, 0),
      historyLength: 0,
    })
    const bad = listing.instances.find(({ id }) => id === "order-bad")
    expect(bad).toMatchObject({ status: "failed", failure: { kind: "nonDeterminism" } })
    expect(bad).not.toHaveProperty("error")
    expect(listing.instances.find(({ id }) => id === "order-2")).toMatchObject({
      status: "waiting",
      waiting: { kind: "signal", signals: ["approve"] },
      historyLength: 1,
    })
    expect(listing.instances.find(({ id }) => id === "order-2/3")).toMatchObject({ parentId: "order-2" })
  })

  it("is served as JSON and is not cached", async () => {
    const response = await get(dashboardOver(setup.store), "/dashboard/api/instances")
    expect(response?.headers.get("content-type")).toContain("application/json")
    expect(response?.headers.get("cache-control")).toBe("no-store")
  })

  it("includes the recorded error text only when payloads are revealed", async () => {
    const listing = (await (await get(dashboardOver(setup.store, { revealPayloads: true }), "/dashboard/api/instances?status=failed"))?.json()) as Listing
    expect(listing.instances.map(({ error }) => error)).toEqual([
      "unknown workflow retired",
      "non-determinism at step 0: history recorded test/Refund, workflow yielded test/Charge",
    ])
  })
})

describe("the instance page", () => {
  const page = async (id: string, options?: Parameters<typeof dashboardOver>[1]) =>
    textOf(await get(dashboardOver(setup.store, options), `/dashboard/instances/${encodeURIComponent(id)}`))

  it("shows the summary and the waiting state", async () => {
    const detail = await page("order-2")
    expect(detail).toContain('<h1>checkout <span class="chip s-waiting">waiting</span></h1>')
    expect(detail).toContain("<dt>Waiting for</dt><dd>signal approve</dd>")
    expect(detail).toContain("version 1, run 1")
  })

  it("shows the history as a timeline of request types and outcomes", async () => {
    const detail = await page("order-1")
    expect(detail).toContain("History of run 1 (2 steps)")
    const steps = [...detail.matchAll(/<li class="(\w*)">\s*<div class="step-head"><span class="idx mono">#(\d+)<\/span><code>([^<]*)<\/code><strong>([^<]+)<\/strong><span class="chip o-(\w+)">/g)]
    expect(steps.map(([, , index, path, type, outcome]) => [index, path, type, outcome])).toEqual([
      ["0", "0", "test/Charge", "ok"],
      ["1", "1", "framework/AwaitAny", "ok"],
    ])
  })

  it("says what replaying the history comes to: the next request of a parked instance", async () => {
    const detail = await page("order-2")
    expect(detail).toContain("Replay")
    expect(detail).toContain("Next, the workflow asks for framework/AwaitAny (step 1).")
  })

  it("says that a completed instance replays to the end", async () => {
    expect(await page("order-1")).toContain("Replay runs to the end")
  })

  it("explains a nonDeterminism failure and says where replay diverges", async () => {
    const detail = await page("order-bad")
    expect(detail).toContain('<span class="chip k-nonDeterminism">nonDeterminism</span>')
    expect(detail).toContain("Non-determinism at step 0: the history recorded test/Refund, the code now yields test/Charge.")
  })

  it("says when there is no code to replay with", async () => {
    expect(await page("legacy-1")).toContain('Cannot replay: workflow &quot;retired&quot; is not registered.')
  })

  it("links parent and children, and shows the lease", async () => {
    const parent = await page("order-2")
    expect(parent).toContain('href="/dashboard/instances/order-2%2F3"')
    const child = await page("order-2/3")
    expect(child).toContain('<a class="mono" href="/dashboard/instances/order-2">order-2</a>')
    const leased = await page("order-lease")
    expect(leased).toContain("worker-7 until 2026-12-21 09:07:00 UTC")
    expect(leased).toContain("live at 2026-12-21 09:06:10 UTC")
  })

  it("marks an expired lease", async () => {
    const later = dashboardOver(setup.store, { now: () => nowMillis + 3_600_000 })
    expect(await textOf(await get(later, "/dashboard/instances/order-lease"))).toContain("expired at 2026-12-21 10:06:10 UTC")
  })

  it("finds an instance whose id has a slash whether or not the client encoded it", async () => {
    const routes = dashboardOver(setup.store)
    expect((await get(routes, "/dashboard/instances/order-2/3"))?.status).toBe(200)
    expect((await get(routes, "/dashboard/instances/order-2%2F3"))?.status).toBe(200)
  })

  it("answers 404 for an unknown instance, as a page and as JSON", async () => {
    const routes = dashboardOver(setup.store)
    const html = await get(routes, "/dashboard/instances/missing")
    expect(html?.status).toBe(404)
    expect(await textOf(html)).toContain("No workflow instance with id &quot;missing&quot;.")
    const json = await get(routes, "/dashboard/api/instances/missing")
    expect(json?.status).toBe(404)
    expect(await json?.json()).toMatchObject({ error: "NotFound" })
    expect((await get(routes, "/dashboard/instances/%E0%A4%A"))?.status).toBe(404)
  })
})

describe("the JSON of one instance", () => {
  it("has the instance, its children, its history and the replay verdict", async () => {
    const report = (await (await get(dashboardOver(setup.store), "/dashboard/api/instances/order-2"))?.json()) as InstanceReport
    expect(report).toEqual({
      instance: {
        id: "order-2",
        name: "checkout",
        version: 1,
        status: "waiting",
        runNumber: 1,
        waiting: { kind: "signal", signals: ["approve"] },
      },
      children: [expect.objectContaining({ id: "order-2/3", name: "cleanup", status: "completed", parentId: "order-2" })],
      moreChildren: false,
      history: [{ index: 0, path: "0", requestType: "test/Charge", outcome: "ok" }],
      position: {
        tag: "next",
        summary: "Next, the workflow asks for framework/AwaitAny (step 1).",
        path: "1",
        requestType: "framework/AwaitAny",
      },
      payloadsRevealed: false,
    })
  })

  it("describes a divergence by the request types on both sides", async () => {
    const report = (await (await get(dashboardOver(setup.store), "/dashboard/api/instances/order-bad"))?.json()) as InstanceReport
    expect(report.instance.failure).toMatchObject({ kind: "nonDeterminism" })
    expect(report.position).toMatchObject({ tag: "nonDeterminism", path: "0", recordedType: "test/Refund", yieldedType: "test/Charge" })
  })

  it("reports a lease with whether it is live", async () => {
    const report = (await (await get(dashboardOver(setup.store), "/dashboard/api/instances/order-lease"))?.json()) as InstanceReport
    expect(report.instance.lease).toEqual({ owner: "worker-7", untilEpochMillis: Date.UTC(2026, 11, 21, 9, 7, 0), live: true })
  })
})

describe("payloads", () => {
  const secrets = ["card-secret-4242", "card-secret-9999", "charge:20"]
  const everything = async (routes: ReturnType<typeof dashboardOver>) =>
    (
      await Promise.all(
        ["/dashboard", "/dashboard/api/instances", "/dashboard/instances/order-2", "/dashboard/api/instances/order-2", "/dashboard/instances/order-bad", "/dashboard/api/instances/order-bad"].map(
          async (path) => textOf(await get(routes, path)),
        ),
      )
    ).join("\n")

  it("are hidden by default: no page and no JSON contains a request payload, a result, an input or a recorded error", async () => {
    const text = await everything(dashboardOver(setup.store))
    expect(secrets.filter((secret) => text.includes(secret))).toEqual([])
    expect(text).not.toContain('"amount"')
    expect(text).not.toContain("workflow yielded")
    expect(await textOf(await get(dashboardOver(setup.store), "/dashboard/instances/order-2"))).toContain("Payloads are hidden")
  })

  it("are shown, escaped, when the dashboard is configured to reveal them", async () => {
    const routes = dashboardOver(setup.store, { revealPayloads: true })
    const detail = await textOf(await get(routes, "/dashboard/instances/order-2"))
    expect(detail).toContain("card-secret-4242")
    expect(detail).toContain("charge:20")
    expect(detail).not.toContain("Payloads are hidden")
    const report = (await (await get(routes, "/dashboard/api/instances/order-2"))?.json()) as InstanceReport
    expect(report.payloadsRevealed).toBe(true)
    expect(report.instance.input).toEqual({ preview: '{"amount":20}', full: '{\n  "amount": 20\n}' })
    expect(report.history[0]?.payload?.preview).toBe('{"amount":20,"card":"card-secret-4242"}')
    expect(report.history[0]?.result?.preview).toBe('"charge:20"')
    const bad = await textOf(await get(routes, "/dashboard/instances/order-bad"))
    expect(bad).toContain("card-secret-9999")
  })

  it("are cut to a preview with the whole value behind a disclosure, and very long values are truncated", async () => {
    const store = memoryWorkflowStore()
    await store.create({ id: "big", name: "checkout", version: 1, input: { text: "x".repeat(30_000) } })
    await store.append("big", { path: "0", request: { type: "test/Charge", payload: { amount: 1, card: "c".repeat(300) } }, result: ok("fine") }, 0)
    const routes = dashboardRoutes({ store, workflows, revealPayloads: true, authorize: () => true })
    const detail = await textOf(await get(routes, "/dashboard/instances/big"))
    const preview = /<details class="value"><summary>request: <span class="mono">([^<]*)<\/span><\/summary><pre>([^<]*)<\/pre>/.exec(detail)
    expect(preview?.[1]?.replaceAll("&quot;", '"').length).toBe(100)
    expect(preview?.[1]?.endsWith("…")).toBe(true)
    expect(preview?.[2]).toContain("c".repeat(300))
    expect(detail).toContain("20")
    expect(detail).toMatch(/… \d+ more characters/)
    const input = (await (await get(routes, "/dashboard/api/instances/big"))?.json()) as InstanceReport
    expect(input.instance.input?.full.length).toBeLessThan(10_100)
  })
})

describe("what the pages do with text they did not write", () => {
  it("escapes an instance id, a workflow name and a failure", async () => {
    const store = memoryWorkflowStore()
    const hostile = '<img src=x onerror="alert(1)">'
    await store.create({ id: hostile, name: `<b>${hostile}`, version: 1, input: hostile })
    await store.setStatus(hostile, { status: "failed", error: hostile })
    const routes = dashboardRoutes({ store, workflows, revealPayloads: true, authorize: () => true })
    for (const path of ["/dashboard", `/dashboard/instances/${encodeURIComponent(hostile)}`, `/dashboard?name=${encodeURIComponent(hostile)}&idPrefix=${encodeURIComponent(hostile)}`]) {
      const page = await textOf(await get(routes, path))
      expect(page).not.toContain("<img")
      expect(page).not.toContain("<b>")
    }
  })
})

describe("who may use it", () => {
  const routes = () => dashboardOver(setup.store)

  it("lets a connection from this machine in, over IPv4, IPv6 and a mapped address", async () => {
    for (const remoteAddress of ["127.0.0.1", "::1", "::ffff:127.0.0.1"]) expect((await get(routes(), "/dashboard", { remoteAddress }))?.status).toBe(200)
  })

  it("turns away a remote connection without the token, with 403, for every path", async () => {
    for (const path of ["/dashboard", "/dashboard/instances/order-1", "/dashboard/api/instances", "/dashboard/api/instances/order-1", "/dashboard/nothing"]) {
      const response = await get(routes(), path, { remoteAddress: "203.0.113.9" })
      expect(response?.status).toBe(403)
      expect(await response?.json()).toMatchObject({ error: "Forbidden" })
    }
  })

  it("lets a remote connection in with the bearer token, and not with another one", async () => {
    const remoteAddress = "203.0.113.9"
    expect((await get(routes(), "/dashboard", { remoteAddress, headers: { authorization: "Bearer s3cret" } }))?.status).toBe(200)
    expect((await get(routes(), "/dashboard", { remoteAddress, headers: { authorization: "Bearer wrong" } }))?.status).toBe(403)
    expect((await get(routes(), "/dashboard", { remoteAddress, headers: { authorization: "s3cret" } }))?.status).toBe(403)
  })

  it("treats a request that arrived without a socket as remote", async () => {
    expect((await get(routes(), "/dashboard", { remoteAddress: undefined }))?.status).toBe(403)
    expect((await get(routes(), "/dashboard", { remoteAddress: undefined, headers: { authorization: "Bearer s3cret" } }))?.status).toBe(200)
  })

  it("lets nobody in remotely when no token is configured, and an empty token is no token", async () => {
    for (const token of [undefined, ""]) {
      const open = dashboardOver(setup.store, { authorize: localOrBearerToken(token) })
      expect((await get(open, "/dashboard", { remoteAddress: "203.0.113.9", headers: { authorization: "Bearer " } }))?.status).toBe(403)
      expect((await get(open, "/dashboard", { remoteAddress: "203.0.113.9", headers: { authorization: "Bearer x" } }))?.status).toBe(403)
    }
  })

  it("reads DASHBOARD_TOKEN when it is not given an authorizer", async () => {
    vi.stubEnv("DASHBOARD_TOKEN", "from-the-environment")
    try {
      const byDefault = dashboardRoutes({ store: setup.store, workflows })
      const remoteAddress = "203.0.113.9"
      expect((await get(byDefault, "/dashboard", { remoteAddress }))?.status).toBe(403)
      expect((await get(byDefault, "/dashboard", { remoteAddress, headers: { authorization: "Bearer from-the-environment" } }))?.status).toBe(200)
      expect((await get(byDefault, "/dashboard", { remoteAddress: "127.0.0.1" }))?.status).toBe(200)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it("asks a custom authorizer, with the request and the address, instead", async () => {
    const seen: (string | undefined)[] = []
    const custom = dashboardOver(setup.store, {
      authorize: ({ request, remoteAddress }) => {
        seen.push(remoteAddress, new URL(request.url).pathname)
        return request.headers.get("x-staff") === "yes"
      },
    })
    expect((await get(custom, "/dashboard", { remoteAddress: "127.0.0.1" }))?.status).toBe(403)
    expect((await get(custom, "/dashboard/api/instances", { remoteAddress: "203.0.113.9", headers: { "x-staff": "yes" } }))?.status).toBe(200)
    expect(seen).toEqual(["127.0.0.1", "/dashboard", "203.0.113.9", "/dashboard/api/instances"])
  })

  it("accepts an authorizer that answers asynchronously", async () => {
    const asynchronous = dashboardOver(setup.store, { authorize: async () => true })
    expect((await get(asynchronous, "/dashboard"))?.status).toBe(200)
  })
})

describe("what it is mounted as", () => {
  it("is read-only: anything but GET is 405", async () => {
    const routes = dashboardOver(setup.store)
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const response = await routes.handle(new Request("http://dashboard.test/dashboard/instances/order-1", { method }), "127.0.0.1")
      expect(response?.status).toBe(405)
      expect(response?.headers.get("allow")).toBe("GET")
    }
    expect((await setup.store.load("order-1"))?.instance.status).toBe("completed")
  })

  it("leaves every other path to the application, including look-alikes of its own", async () => {
    const routes = dashboardOver(setup.store)
    for (const path of ["/", "/orders", "/dashboards", "/dashboard-old/instances/order-1", "/api/dashboard"]) expect(await get(routes, path)).toBeUndefined()
  })

  it("answers 404 under its own path for a page it does not have", async () => {
    const routes = dashboardOver(setup.store)
    expect((await get(routes, "/dashboard/nothing"))?.status).toBe(404)
    expect((await get(routes, "/dashboard/api/nothing"))?.status).toBe(404)
    expect((await get(routes, "/dashboard/instances"))?.status).toBe(404)
  })

  it("serves under another base path, with links that stay under it", async () => {
    const routes = dashboardOver(setup.store, { basePath: "/ops/workflows/" })
    expect(routes.basePath).toBe("/ops/workflows")
    expect(await get(routes, "/dashboard")).toBeUndefined()
    const page = await textOf(await get(routes, "/ops/workflows"))
    expect(page).toContain('href="/ops/workflows/instances/order-1"')
    expect(page).toContain('action="/ops/workflows"')
    expect(page).not.toContain('"/dashboard')
    expect((await get(routes, "/ops/workflows/"))?.status).toBe(200)
  })
})
