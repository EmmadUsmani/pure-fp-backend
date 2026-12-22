import * as fc from "fast-check"
import { describe, expect, it } from "vitest"
import { deepEqual } from "../../../src/core/workflow/index.ts"

describe("deepEqual", () => {
  it("compares primitives", () => {
    expect(deepEqual(1, 1)).toBe(true)
    expect(deepEqual(1, 2)).toBe(false)
    expect(deepEqual("a", "a")).toBe(true)
    expect(deepEqual(null, null)).toBe(true)
    expect(deepEqual(null, undefined)).toBe(false)
    expect(deepEqual(Number.NaN, Number.NaN)).toBe(true)
    expect(deepEqual(0, "0")).toBe(false)
  })

  it("compares objects regardless of key order", () => {
    expect(deepEqual({ a: 1, b: 2 }, { b: 2, a: 1 })).toBe(true)
    expect(deepEqual({ a: 1 }, { a: 1, b: 2 })).toBe(false)
    expect(deepEqual({ a: 1 }, { a: 2 })).toBe(false)
  })

  it("compares arrays by position and length", () => {
    expect(deepEqual([1, 2], [1, 2])).toBe(true)
    expect(deepEqual([1, 2], [2, 1])).toBe(false)
    expect(deepEqual([1], [1, 2])).toBe(false)
    expect(deepEqual([], {})).toBe(false)
  })

  it("compares nested structures", () => {
    expect(deepEqual({ a: [{ b: { c: [1, 2] } }] }, { a: [{ b: { c: [1, 2] } }] })).toBe(true)
    expect(deepEqual({ a: [{ b: { c: [1, 2] } }] }, { a: [{ b: { c: [1, 3] } }] })).toBe(false)
  })

  it("treats an undefined property as a missing one, as a JSON round trip does", () => {
    expect(deepEqual({ a: 1, b: undefined }, { a: 1 })).toBe(true)
    expect(deepEqual({ a: 1 }, { a: 1, b: undefined })).toBe(true)
    expect(deepEqual({ a: undefined }, { a: null })).toBe(false)
  })

  it("equals itself after a JSON round trip", async () => {
    await fc.assert(
      fc.property(fc.jsonValue(), (value) => {
        expect(deepEqual(value, JSON.parse(JSON.stringify(value)))).toBe(true)
      }),
    )
  })
})
