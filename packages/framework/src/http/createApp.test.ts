import { afterEach, describe, expect, it, vi } from "vitest"
import { handledWorkflowIds, testApp } from "./http.fixtures.ts"

const app = testApp()
const request = (path: string, init?: RequestInit) => app.fetch(new Request(`http://localhost${path}`, init))
const post = (path: string, body: string, headers: Record<string, string> = { "content-type": "application/json" }) =>
  request(path, { method: "POST", body, headers })

afterEach(() => {
  handledWorkflowIds.length = 0
  vi.restoreAllMocks()
})

describe("createApp.fetch routing", () => {
  it("binds path params and query to the workflow input", async () => {
    const response = await request("/items/abc?n=21")
    expect(response.status).toBe(200)
    expect(response.headers.get("content-type")).toContain("application/json")
    expect(await response.json()).toEqual({ id: "abc", doubled: 42 })
  })

  it("passes a parsed JSON body to the input schema", async () => {
    const response = await post("/items/abc", JSON.stringify({ n: 4 }))
    expect(response.status).toBe(201)
    expect(await response.json()).toEqual({ id: "abc", doubled: 8 })
  })

  it("routes by method on the same path", async () => {
    expect((await request("/items/abc?n=1", { method: "DELETE" })).status).toBe(204)
  })

  it("answers an unknown path or method with a JSON 404", async () => {
    for (const response of [await request("/nope"), await request("/crash", { method: "PUT" })]) {
      expect(response.status).toBe(404)
      expect(await response.json()).toEqual({ error: "NotFound" })
    }
  })

  it("sends an empty body when respond gives none", async () => {
    const response = await request("/items/abc?n=1", { method: "DELETE" })
    expect(await response.text()).toBe("")
  })
})

describe("createApp.fetch validation", () => {
  it("rejects a body that is not valid JSON with 400, without running the workflow", async () => {
    const response = await post("/items/abc", "{not json")
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: "InvalidBody" })
    expect(handledWorkflowIds).toEqual([])
  })

  it("rejects a non-JSON body with 400", async () => {
    const response = await post("/items/abc", "hello", { "content-type": "text/plain" })
    expect(response.status).toBe(400)
  })

  it("rejects input the schema refuses with 400 and its issues", async () => {
    const response = await request("/items/abc?n=lots")
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: "InvalidInput", issues: [{ message: "n must be a number" }] })
    expect(handledWorkflowIds).toEqual([])
  })
})

describe("createApp.fetch workflow ids", () => {
  it("uses a fresh id per request and reports it in X-Workflow-Id", async () => {
    const first = await request("/items/abc?n=1")
    const second = await request("/items/abc?n=1")
    expect(first.headers.get("x-workflow-id")).toMatch(/^[0-9a-f-]{36}$/)
    expect(second.headers.get("x-workflow-id")).not.toBe(first.headers.get("x-workflow-id"))
    expect(handledWorkflowIds).toEqual([first.headers.get("x-workflow-id"), second.headers.get("x-workflow-id")])
  })

  it("uses the Idempotency-Key header as the workflow id", async () => {
    const response = await request("/items/abc?n=1", { headers: { "Idempotency-Key": "client-key-1" } })
    expect(response.headers.get("x-workflow-id")).toBe("GET /items/:id client-key-1")
    expect(handledWorkflowIds).toEqual(["GET /items/:id client-key-1"])
  })
})

describe("createApp.fetch crashes", () => {
  it("answers 500 with the workflow id and logs the recorded history", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined)
    const response = await request("/crash", { headers: { "Idempotency-Key": "doomed" } })
    expect(response.status).toBe(500)
    expect(response.headers.get("x-workflow-id")).toBe("GET /crash doomed")
    expect(await response.json()).toEqual({ error: "Internal", workflowId: "GET /crash doomed" })
    expect(log).toHaveBeenCalledWith(
      "workflow crash crashed",
      expect.objectContaining({
        workflowId: "GET /crash doomed",
        error: "boom",
        history: [expect.objectContaining({ path: "0" })],
      }),
    )
  })
})
