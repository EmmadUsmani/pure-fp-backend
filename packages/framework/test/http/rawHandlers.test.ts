import { describe, expect, it } from "vitest"
import { call, defineRequest, defineWorkflow, ok } from "../../src/core/index.ts"
import { createApp, route, type RawHandler } from "../../src/http/index.ts"
import { handler } from "../../src/runtime/index.ts"
import { testApp } from "./fixtures.ts"

const Echo = defineRequest<{ readonly n: number }, never, number>()("test/Echo")
const echo = defineWorkflow({ name: "echo" }, function* (input: { readonly n: number }) {
  const result = yield* call(Echo.make(input))
  return result.ok ? result.value : -1
})

/** An app with one JSON route at `GET /plain` and the given raw handlers. */
const appWith = (...fetchHandlers: readonly RawHandler[]) =>
  createApp(
    [
      route({
        method: "GET",
        path: "/plain",
        input: { "~standard": { version: 1, vendor: "test", validate: () => ({ value: { n: 1 } }) } },
        workflow: echo,
        respond: (output) => ({ status: 200, body: { echoed: output } }),
      }),
    ],
    { handlers: handler(Echo, async ({ n }) => ok(n)), fetchHandlers },
  )

const page: RawHandler = async (request) =>
  new URL(request.url).pathname === "/page" ? new Response("<p>hi</p>", { headers: { "content-type": "text/html" } }) : undefined

describe("createApp raw handlers", () => {
  it("answers with the handler's response before the route table, and falls through on undefined", async () => {
    const app = appWith(page)
    const answered = await app.fetch(new Request("http://localhost/page"))
    expect(answered.status).toBe(200)
    expect(answered.headers.get("content-type")).toBe("text/html")
    expect(await answered.text()).toBe("<p>hi</p>")

    expect(await (await app.fetch(new Request("http://localhost/plain"))).json()).toEqual({ echoed: 1 })
    expect((await app.fetch(new Request("http://localhost/nowhere"))).status).toBe(404)
  })

  it("may take over a path a route serves, for any method", async () => {
    const app = appWith(async (request) => (new URL(request.url).pathname === "/plain" ? new Response(request.method, { status: 202 }) : undefined))
    const put = await app.fetch(new Request("http://localhost/plain", { method: "PUT", body: "x" }))
    expect(put.status).toBe(202)
    expect(await put.text()).toBe("PUT")
    expect((await app.fetch(new Request("http://localhost/plain"))).status).toBe(202)
  })

  it("tries the handlers in order and stops at the first answer", async () => {
    const asked: string[] = []
    const app = appWith(
      async () => (asked.push("first"), undefined),
      async () => (asked.push("second"), new Response("second")),
      async () => (asked.push("third"), new Response("third")),
    )
    expect(await (await app.fetch(new Request("http://localhost/anything"))).text()).toBe("second")
    expect(asked).toEqual(["first", "second"])
  })

  it("passes a body that the handlers did not read on to the routes", async () => {
    const app = testApp()
    const withHandler = createApp([], { handlers: handler(Echo, async () => ok(0)), fetchHandlers: [async () => undefined] })
    expect((await withHandler.fetch(new Request("http://localhost/x", { method: "POST", body: "{}" }))).status).toBe(404)
    expect((await app.fetch(new Request("http://localhost/items/a?n=2", { method: "POST", body: "{}" }))).status).toBe(201)
  })

  it("has no peer address through fetch", async () => {
    let seen: { readonly remoteAddress?: string } | undefined
    await appWith(async (_request, info) => ((seen = info), undefined)).fetch(new Request("http://localhost/plain"))
    expect(seen).toEqual({})
  })

  it("answers 500 for a handler that throws, without taking down the app", async () => {
    const app = appWith(async (request) => {
      if (new URL(request.url).pathname === "/boom") throw new Error("boom")
      return undefined
    })
    const response = await app.fetch(new Request("http://localhost/boom"))
    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ error: "Internal" })
    expect((await app.fetch(new Request("http://localhost/plain"))).status).toBe(200)
  })

  it("serves the same over a real server, with the peer's address", async () => {
    const seen: (string | undefined)[] = []
    const app = appWith(async (request, { remoteAddress }) => {
      seen.push(remoteAddress)
      return new URL(request.url).pathname === "/page" ? new Response(`from ${remoteAddress ?? "nowhere"}`) : undefined
    })
    const server = await app.listen(0)
    try {
      const base = `http://127.0.0.1:${server.port}`
      expect(await (await fetch(`${base}/page`)).text()).toMatch(/^from (::ffff:)?127\.0\.0\.1$/)
      expect(await (await fetch(`${base}/plain`)).json()).toEqual({ echoed: 1 })
      expect(seen.every((address) => address === "127.0.0.1" || address === "::ffff:127.0.0.1")).toBe(true)
    } finally {
      await server.close()
    }
  })
})
