import { defineRequest, ok } from "../../src/core/index.ts"
import { describe, expect, it } from "vitest"
import { combineHandlers, handler } from "../../src/runtime/handler.ts"

const Ping = defineRequest<{ readonly n: number }, never, number>()("Ping")
const Pong = defineRequest<void, never, string>()("Pong")

describe("handlers", () => {
  it("are keyed by request type and combine", () => {
    const handlers = combineHandlers(
      handler(Ping, async ({ n }) => ok(n + 1)),
      handler(Pong, async () => ok("pong")),
    )
    expect(Object.keys(handlers).sort()).toEqual(["Ping", "Pong"])
  })
})
