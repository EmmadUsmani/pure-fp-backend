import { describe, expect, it } from "vitest"
import { bearerTokenAuthorizer, type McpCallContext } from "../../../app/mcp/index.ts"

const base: McpCallContext = { tool: "placeOrder", requestId: 1 }
const withHeader = (authorization: string): McpCallContext => ({ ...base, headers: { authorization } })

describe("bearerTokenAuthorizer", () => {
  const authorize = bearerTokenAuthorizer("s3cret")

  it("allows the expected token from the Authorization header or the transport's authInfo", () => {
    expect(authorize(withHeader("Bearer s3cret"))).toBe(true)
    expect(authorize(withHeader("bearer s3cret"))).toBe(true)
    expect(authorize({ ...base, authInfo: { token: "s3cret", clientId: "c", scopes: [] } })).toBe(true)
  })

  it("denies a wrong token, a missing token and another scheme", () => {
    expect(authorize(withHeader("Bearer wrong"))).toBe(false)
    expect(authorize(withHeader("Basic s3cret"))).toBe(false)
    expect(authorize(base)).toBe(false)
    expect(authorize({ ...base, headers: {} })).toBe(false)
    expect(authorize({ ...base, authInfo: { token: "wrong", clientId: "c", scopes: [] } })).toBe(false)
  })

  it("denies everything when no token is configured, even an empty one", () => {
    expect(bearerTokenAuthorizer(undefined)(withHeader("Bearer anything"))).toBe(false)
    expect(bearerTokenAuthorizer("")(withHeader("Bearer "))).toBe(false)
    expect(bearerTokenAuthorizer("")({ ...base, authInfo: { token: "", clientId: "c", scopes: [] } })).toBe(false)
  })
})
