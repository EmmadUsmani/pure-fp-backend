export const invalidCursor = (): Error => new Error("not a cursor this store handed out")

/** An opaque, URL-safe page cursor: whatever position a store resumes a listing from, as text. */
export const encodeCursor = (position: unknown): string => Buffer.from(JSON.stringify(position)).toString("base64url")

/** The position inside `cursor`, still to be checked by the store that handed it out; rejects text that is no cursor at all. */
export const decodeCursor = (cursor: string): unknown => {
  try {
    const position: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"))
    return position
  } catch {
    throw invalidCursor()
  }
}

