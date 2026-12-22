import { randomBytes } from "node:crypto"
import * as fc from "fast-check"
import { describe, expect, it } from "vitest"
import { aesGcmCodec, identityCodec } from "../../../app/runtime/codec.ts"

const base64 = /^[A-Za-z0-9+/]*={0,2}$/

describe("identityCodec", () => {
  it("returns the value it is given", () => {
    const value = { a: [1, null] }
    expect(identityCodec.encode(value)).toBe(value)
    expect(identityCodec.decode(value)).toBe(value)
  })
})

describe("aesGcmCodec", () => {
  const codec = aesGcmCodec(randomBytes(32))

  it("round-trips any JSON value", async () => {
    await fc.assert(
      fc.property(fc.jsonValue(), (value) => {
        // Compare against the JSON round-trip: JSON itself turns -0 into 0.
        expect(codec.decode(codec.encode(value))).toEqual(JSON.parse(JSON.stringify(value)))
      }),
    )
  })

  it("seals into a JSON-safe { v, iv, tag, data } of base64 strings, with a 12-byte IV and a 16-byte tag", () => {
    const sealed = codec.encode({ secret: "plain" }) as Record<string, unknown>
    expect(Object.keys(sealed).sort()).toEqual(["data", "iv", "tag", "v"])
    expect(sealed.v).toBe(1)
    for (const field of ["iv", "tag", "data"]) expect(sealed[field]).toMatch(base64)
    expect(Buffer.from(sealed.iv as string, "base64")).toHaveLength(12)
    expect(Buffer.from(sealed.tag as string, "base64")).toHaveLength(16)
    expect(JSON.parse(JSON.stringify(sealed))).toEqual(sealed)
    expect(JSON.stringify(sealed)).not.toContain("plain")
  })

  it("uses a fresh IV for every value, so equal values seal differently", () => {
    const [first, second] = [codec.encode("same"), codec.encode("same")] as { iv: string; data: string }[]
    expect(first?.iv).not.toBe(second?.iv)
    expect(first?.data).not.toBe(second?.data)
  })

  it("rejects a value sealed with another key, a tampered value and a value that was never sealed", () => {
    const sealed = codec.encode("secret") as { data: string }
    expect(() => aesGcmCodec(randomBytes(32)).decode(sealed)).toThrow()
    expect(() => codec.decode({ ...sealed, data: Buffer.from("tampered").toString("base64") })).toThrow()
    expect(() => codec.decode("secret")).toThrow(TypeError)
    expect(() => codec.decode(null)).toThrow(TypeError)
  })

  it("needs a 32-byte key", () => {
    expect(() => aesGcmCodec(randomBytes(16))).toThrow(RangeError)
    expect(() => aesGcmCodec(randomBytes(32))).not.toThrow()
  })
})
