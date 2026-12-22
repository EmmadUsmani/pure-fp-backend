import { describe, expect, it } from "vitest"
import { err, flatMap, map, ok } from "../../src/core/result.ts"

describe("Result", () => {
  it("maps and chains successes", () => {
    const doubled = map(ok(2), (n) => n * 2)
    expect(flatMap(doubled, (n) => (n > 3 ? ok(n) : err("small")))).toEqual(ok(4))
  })

  it("short-circuits on the first error", () => {
    expect(flatMap(err("boom"), () => ok(1))).toEqual(err("boom"))
    expect(map(err("boom"), () => 1)).toEqual(err("boom"))
  })
})
