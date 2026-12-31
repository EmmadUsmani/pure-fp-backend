import { describe, expect, it } from "vitest"
import { testApp } from "./http.fixtures.ts"

describe("createApp.listen", () => {
  it("serves real requests on a bound port and stops on close", async () => {
    const server = await testApp().listen(0)
    expect(server.port).toBeGreaterThan(0)

    const response = await fetch(`http://127.0.0.1:${server.port}/items/abc?n=5`, {
      headers: { "Idempotency-Key": "over-the-wire" },
    })
    expect(response.status).toBe(200)
    expect(response.headers.get("x-workflow-id")).toBe("GET /items/:id over-the-wire")
    expect(await response.json()).toEqual({ id: "abc", doubled: 10 })
    expect((await fetch(`http://127.0.0.1:${server.port}/nope`)).status).toBe(404)

    await server.close()
    await expect(fetch(`http://127.0.0.1:${server.port}/items/abc?n=5`)).rejects.toThrow()
  })

  it("rejects when the port is taken", async () => {
    const first = await testApp().listen(0)
    await expect(testApp().listen(first.port)).rejects.toThrow()
    await first.close()
  })
})
