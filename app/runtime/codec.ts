import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto"

/** Transforms every payload a workflow store keeps at rest. `decode(encode(value))` must give `value` back. */
export type PayloadCodec = {
  /** The result must be JSON-safe. */
  encode(value: unknown): unknown
  decode(value: unknown): unknown
}

export const identityCodec: PayloadCodec = { encode: (value) => value, decode: (value) => value }

type Sealed = { readonly v: 1; readonly iv: string; readonly tag: string; readonly data: string }

const keyBytes = 32
const ivBytes = 12

const isSealed = (value: unknown): value is Sealed => {
  const sealed = value as Partial<Record<keyof Sealed, unknown>> | null
  return (
    typeof sealed === "object" &&
    sealed !== null &&
    sealed.v === 1 &&
    typeof sealed.iv === "string" &&
    typeof sealed.tag === "string" &&
    typeof sealed.data === "string"
  )
}

/**
 * AES-256-GCM with a random IV per value: `{ v: 1, iv, tag, data }`, base64. A value is JSON-serialised
 * before it is sealed, so it must be a JSON value (`undefined` is sealed as `null`). `decode` throws on a value that was not sealed
 * with this key.
 */
export const aesGcmCodec = (key: Uint8Array): PayloadCodec => {
  if (key.byteLength !== keyBytes) throw new RangeError(`AES-256-GCM needs a ${keyBytes}-byte key, got ${key.byteLength}`)
  return {
    encode: (value) => {
      const iv = randomBytes(ivBytes)
      const cipher = createCipheriv("aes-256-gcm", key, iv)
      const data = Buffer.concat([cipher.update(JSON.stringify(value) ?? "null", "utf8"), cipher.final()])
      return { v: 1, iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: data.toString("base64") }
    },
    decode: (value) => {
      if (!isSealed(value)) throw new TypeError("not a value sealed by aesGcmCodec")
      const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(value.iv, "base64"))
      decipher.setAuthTag(Buffer.from(value.tag, "base64"))
      const plain = Buffer.concat([decipher.update(Buffer.from(value.data, "base64")), decipher.final()])
      return JSON.parse(plain.toString("utf8")) as unknown
    },
  }
}
