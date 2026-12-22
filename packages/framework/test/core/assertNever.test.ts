import { describe, expect, it } from "vitest"
import { assertNever } from "../../src/core/assertNever.ts"

describe("assertNever", () => {
  it("throws when reached at runtime", () => {
    expect(() => assertNever("unexpected" as never)).toThrow("Unhandled case")
  })
})
